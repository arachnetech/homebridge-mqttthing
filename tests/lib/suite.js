// Shared test suite, run against each supported Homebridge major version.
// Uses the real Homebridge API and a local in-process MQTT broker.
'use strict';

const { test, before, after } = require( 'node:test' );
const assert = require( 'node:assert/strict' );
const fs = require( 'node:fs' );
const net = require( 'node:net' );
const os = require( 'node:os' );
const path = require( 'node:path' );
const { pathToFileURL } = require( 'node:url' );
const { setTimeout: sleep } = require( 'node:timers/promises' );

const root = path.resolve( __dirname, '../..' );
const mqttlib = require( '../../libs/mqttlib' );
const schema = require( '../../config.schema.json' ).schema.properties;

module.exports = function( homebridgePackage ) {

    let api, C, Thing, broker, server, url, storage;
    const published = [];
    const messages = [];

    // Homebridge 1 is built to lib, Homebridge 2 to dist
    function importHomebridge( file ) {
        const base = path.join( root, 'node_modules', homebridgePackage );
        const found = [ 'dist', 'lib' ].map( ( dir ) => path.join( base, dir, file ) ).find( fs.existsSync );
        assert.ok( found, `${homebridgePackage}: ${file} not found` );
        return import( pathToFileURL( found ).href );
    }

    function create( config ) {
        const capture = ( ...args ) => messages.push( `${config.name}: ${args.join( ' ' )}` );
        const log = Object.assign( ( ...args ) => capture( ...args ), {
            info: capture, warn: capture, error: capture, debug: capture, success: capture
        } );
        const services = new Thing( log, { accessory: 'mqttthing', url, ...config }, api ).getServices();
        return {
            services,
            get: ( characteristic ) => {
                const service = services.find( ( s ) => s.testCharacteristic( characteristic ) );
                assert.ok( service, `${config.name}: characteristic missing` );
                return service.getCharacteristic( characteristic );
            }
        };
    }

    async function until( predicate, what ) {
        for( let i = 0; i < 100; i++ ) {
            if( predicate() ) {
                return;
            }
            await sleep( 30 );
        }
        assert.fail( `Timed out waiting for ${what}` );
    }

    // publish once mqttthing has subscribed, so the message can't be missed
    async function send( topic, payload ) {
        await until( () => subscribed.has( topic ), `subscription to ${topic}` );
        await new Promise( ( resolve, reject ) => broker.publish(
            { topic, payload: Buffer.from( payload ), qos: 0, retain: false },
            ( err ) => err ? reject( err ) : resolve() ) );
    }
    const subscribed = new Set();

    before( async () => {
        const { User } = await importHomebridge( 'user.js' );
        storage = fs.mkdtempSync( path.join( os.tmpdir(), 'mqttthing-test-' ) );
        User.setStoragePath( storage );
        const { HomebridgeAPI } = await importHomebridge( 'api.js' );
        api = new HomebridgeAPI();
        api.registerAccessory = ( plugin, name, constructor ) => {
            Thing = constructor;
        };
        C = api.hap.Characteristic;
        console.warn = ( ...args ) => messages.push( args.join( ' ' ) );
        require( '../../index.js' )( api );

        broker = await require( 'aedes' ).Aedes.createBroker();
        broker.on( 'subscribe', ( subs ) => subs.forEach( ( s ) => subscribed.add( s.topic ) ) );
        broker.on( 'publish', ( packet, client ) => {
            if( client ) {
                published.push( { topic: packet.topic, message: packet.payload.toString() } );
            }
        } );
        server = net.createServer( broker.handle );
        await new Promise( ( resolve ) => server.listen( 0, '127.0.0.1', resolve ) );
        url = `mqtt://127.0.0.1:${server.address().port}`;
    } );

    after( () => {
        server.close();
        broker.close();
        fs.rmSync( storage, { recursive: true, force: true } );
    } );

    test( 'every accessory type loads, with no topics and with all topics', () => {
        const types = schema.type.oneOf.map( ( t ) => t.enum[ 0 ] ).filter( ( t ) => t !== 'custom' );
        for( const type of types ) {
            const all = Object.fromEntries( Object.keys( schema.topics.properties ).map( ( t ) => [ t, `all/${type}/${t}` ] ) );
            for( const [ name, topics ] of [ [ `${type} min`, {} ], [ `${type} full`, all ] ] ) {
                // accessory information service is always present
                assert.ok( create( { type, name, topics } ).services.length > 1, `${name} created no services` );
            }
        }
        assert.deepEqual( messages.filter( ( m ) => /Exception|Unrecognized|not in required or optional/.test( m ) ), [] );
    } );

    test( 'switch follows MQTT and publishes changes', async () => {
        const on = create( { type: 'switch', name: 'switch', topics: { getOn: 'sw/get', setOn: 'sw/set' } } ).get( C.On );
        await send( 'sw/get', 'true' );
        await until( () => on.value === true, 'switch to turn on' );
        await on.handleSetRequest( false );
        await until( () => published.some( ( p ) => p.topic === 'sw/set' && p.message === 'false' ), 'publish' );
    } );

    test( 'connection is retried after the broker refuses it', async () => {
        let attempts = 0;
        broker.authenticate = ( client, username, password, done ) => {
            if( username !== 'refused' || ++attempts > 1 ) {
                return done( null, true );
            }
            done( Object.assign( new Error( 'unavailable' ), { returnCode: 3 } ), false );
        };
        create( { type: 'switch', name: 'refused', username: 'refused', topics: { getOn: 'refused/get' } } );
        await until( () => subscribed.has( 'refused/get' ), 'reconnection' );
        assert.equal( attempts, 2 );
    } );

    test( 'JSONPath topics extract values, and bad messages are ignored', async () => {
        const values = {};
        const queries = {
            plain: '$.ENERGY.Power', zero: '$.zero', index: '$.list[1].v', last: '$.list[-1:].v', recursive: '$..Deep',
            filter: '$.list[?(@.n.length==1)].v', keys: '$.ENERGY["Missing","Power"]', quoted: '$["with-dash"]'
        };
        const ctx = { log: ( m ) => messages.push( m ), config: { name: 'jsonpath', url } };
        const client = mqttlib.init( ctx );
        for( const [ name, query ] of Object.entries( queries ) ) {
            mqttlib.subscribe( ctx, `json/state${query}`, name, ( topic, value ) => {
                values[ name ] = value;
            } );
        }
        await until( () => subscribed.has( 'json/state' ), 'subscription' );
        for( const bad of [ 'not json', '', '{"half":', 'null' ] ) {
            await send( 'json/state', bad );
        }
        await send( 'json/state', JSON.stringify( { zero: 0, 'with-dash': 7, ENERGY: { Power: 12, Deep: 3 },
            list: [ { v: 1 }, { v: 2, n: 'x' }, { v: 9 } ] } ) );
        await until( () => values.plain === 12, 'value' );
        client.end( true );
        assert.deepEqual( values, { plain: 12, zero: 0, index: 2, last: 9, recursive: 3, filter: 2, keys: 12, quoted: 7 } );
    } );

    test( 'invalid port only disables its own accessory', () => {
        assert.deepEqual( create( { type: 'switch', name: 'badport', url: 'mqtt://localhost:99999', topics: {} } ).services, [] );
        assert.ok( messages.some( ( m ) => /^badport: MQTT initialisation failed: .*99999.*until its MQTT settings are corrected/.test( m ) ) );
    } );

    test( 'secrets are not logged', () => {
        const logged = [];
        for( const brokerUrl of [ 'mqtt://user:s3cret@127.0.0.1:1', 'user:s3cret@127.0.0.1:1',
            'ws://127.0.0.1:1/mqtt?token=s3cret' ] ) {
            mqttlib.init( { log: ( m ) => logged.push( m ), config: { name: 'secrets', url: brokerUrl, logMqtt: true, password: 's3cret',
                mqttOptions: { key: 's3cret', passphrase: 's3cret' } } } ).end( true );
        }
        assert.equal( logged.filter( ( m ) => m.startsWith( 'MQTT URL: ' ) ).length, 3 );
        assert.deepEqual( logged.filter( ( m ) => m.includes( 's3cret' ) ), [] );

        // invalid URLs, which some versions of Node.js reject with an error containing the URL
        for( const password of [ 's3cret/', 's3cret:/@s3cret', 's3cret?', 's3cret#' ] ) {
            create( { type: 'switch', name: 'badurl', url: `mqtt://user:${password}@127.0.0.1:1`, logMqtt: true, topics: {} } );
        }
        assert.ok( messages.some( ( m ) => m.startsWith( 'badurl: MQTT URL: ' ) ) );
        assert.deepEqual( messages.filter( ( m ) => m.includes( 's3cret' ) ), [] );
    } );

    test( 'carbon monoxide level is reported', async () => {
        const level = create( { type: 'carbonMonoxideSensor', name: 'co', topics: {
            getCarbonMonoxideDetected: 'co/detected', getCarbonMonoxideLevel: 'co/level' } } ).get( C.CarbonMonoxideLevel );
        await send( 'co/level', '12' );
        await until( () => level.value === 12, 'level' );
    } );

    test( 'accessory with history loads, and only then is the history library loaded', () => {
        const isLoaded = () => Object.keys( require.cache ).some( ( file ) => file.includes( 'fakegato-history' ) );
        create( { type: 'temperatureSensor', name: 'no history', topics: { getCurrentTemperature: 'nohistory/temp' } } );
        assert.ok( !isLoaded(), 'history library loaded without being used' );
        const { services } = create( { type: 'temperatureSensor', name: 'history', history: true,
            topics: { getCurrentTemperature: 'history/temp' } } );
        assert.ok( services.length > 2, 'history service missing' );
        assert.ok( isLoaded() );
    } );

    test( 'adaptive lighting publishes when HomeKit sets color temperature', async () => {
        const ct = create( { type: 'lightbulb', name: 'adaptive', adaptiveLighting: true,
            topics: { setHSV: 'adaptive/set', getHSV: 'adaptive/get' } } ).get( C.ColorTemperature );
        await sleep( 500 );
        published.length = 0;
        await ct.handleSetRequest( 300 );
        await until( () => published.some( ( p ) => p.topic === 'adaptive/set' ), 'publish' );
    } );

    for( const [ name, topic ] of [
        [ 'StatusLowBattery', 'getStatusLowBattery' ],
        [ 'StatusTampered', 'getStatusTampered' ],
        [ 'StatusFault', 'getStatusFault' ]
    ] ) {
        test( `${name} is pushed to HomeKit`, async () => {
            const status = create( { type: 'contactSensor', name, topics: {
                getContactSensorState: `${name}/state`, [ topic ]: `${name}/status` } } ).get( C[ name ] );
            await send( `${name}/status`, 'true' );
            await until( () => status.value === 1, 'status' );
        } );
    }

    test( 'thermostat range limits target but not current temperature', async () => {
        const thermostat = create( { type: 'thermostat', name: 'boiler', minTemperature: 30, maxTemperature: 60, topics: {
            getCurrentTemperature: 'boiler/current', setTargetTemperature: 'boiler/target' } } );
        const target = thermostat.get( C.TargetTemperature );
        assert.equal( target.props.minValue, 30 );
        assert.equal( target.props.maxValue, 60 );
        assert.equal( target.value, 30 );
        await send( 'boiler/current', '20' );
        await until( () => thermostat.get( C.CurrentTemperature ).value === 20, 'current temperature' );
    } );

    test( 'adaptive lighting does not change color at startup', async () => {
        create( { type: 'lightbulb', name: 'startup', adaptiveLighting: true,
            topics: { setHSV: 'startup/set', getHSV: 'startup/get' } } );
        await until( () => subscribed.has( 'startup/get' ), 'subscription' );
        await sleep( 1000 );
        assert.deepEqual( published.filter( ( p ) => p.topic === 'startup/set' ), [] );
    } );

    test( 'color light turned on by the device is shown as on', async () => {
        for( const [ set, get, message ] of [ [ 'setHSV', 'getHSV', '10,20,100' ], [ 'setRGB', 'getRGB', '255,0,0' ] ] ) {
            const on = create( { type: 'lightbulb', name: get, topics: { [ set ]: `${get}/set`, [ get ]: `${get}/get` } } ).get( C.On );
            await send( `${get}/get`, message );
            await until( () => on.value === true, `${get} to turn on` );
        }
    } );
};

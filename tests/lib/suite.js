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
const schema = require( '../../config.schema.json' ).schema.properties.accessories.items.properties;

module.exports = function( homebridgePackage ) {

    let api, C, Thing, Platform, broker, server, url, storage;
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

    function createPlatform( config ) {
        const capture = ( ...args ) => messages.push( args.join( ' ' ) );
        const log = Object.assign( ( ...args ) => capture( ...args ), {
            info: capture, warn: capture, error: capture, debug: capture, success: capture
        } );
        let accessories;
        new Platform( log, config === undefined ? config : { platform: 'mqttthing', url, ...config }, api ).accessories( ( list ) => {
            accessories = list;
        } );
        return accessories;
    }

    // create a platform with one accessory, and get its characteristics
    function createStrict( config, platformConfig ) {
        const [ accessory ] = createPlatform( { ...platformConfig, accessories: [ config ] } );
        const services = accessory.getServices();
        return ( characteristic ) => services.find( ( s ) => s.testCharacteristic( characteristic ) ).getCharacteristic( characteristic );
    }

    // value as read by HomeKit, or undefined for "No Response"
    const read = ( charac ) => charac.handleGetRequest().catch( ( status ) => {
        assert.equal( status, -70402 );
    } );

    // set as HomeKit does, with a connection. Returns whether it succeeded.
    const setFromHomeKit = ( charac, value ) => charac.handleSetRequest( value, {} ).then( () => true, ( status ) => {
        assert.equal( status, -70402 );
        return false;
    } );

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
        api.registerPlatform = ( plugin, name, constructor ) => {
            assert.equal( name, require( '../../config.schema.json' ).pluginAlias );
            Platform = constructor;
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

    test( 'platform: every accessory type loads, and keeps its name', () => {
        const all = Object.fromEntries( Object.keys( schema.topics.properties ).map( ( t ) => [ t, `platform/${t}` ] ) );
        const types = schema.type.oneOf.map( ( t ) => t.enum[ 0 ] ).filter( ( t ) => t !== 'custom' );
        for( const topics of [ {}, all ] ) {
            const accessories = createPlatform( { accessories: types.map( ( type ) => ( { type, name: `p ${type}`, topics } ) ) } );
            assert.deepEqual( accessories.map( ( a ) => a.name ), types.map( ( type ) => `p ${type}` ) );
            accessories.forEach( ( a ) => assert.ok( a.getServices().length > 1, `${a.name} created no services` ) );
        }
        assert.deepEqual( messages.filter( ( m ) => /Exception|Unrecognized|not in required or optional/.test( m ) ), [] );
    } );

    test( 'platform: missing and invalid settings are ignored', () => {
        assert.deepEqual( createPlatform( undefined ), [] );
        assert.deepEqual( createPlatform( {} ), [] );
        assert.deepEqual( createPlatform( { accessories: 'lamp' } ), [] );
        const good = { type: 'switch', name: 'good' };
        const names = createPlatform( { accessories: [ null, 'x', {}, { type: 'switch' }, { type: 'switch', name: 5 }, good, good ] } )
            .map( ( a ) => a.name );
        assert.deepEqual( names, [ 'good' ] );
    } );

    test( 'platform: broker settings are only shared with accessories without their own URL', async () => {
        const logins = {};
        const authenticate = broker.authenticate;
        broker.authenticate = ( client, username, password, done ) => {
            logins[ client.id.split( '_' )[ 1 ] ] = { id: client.id, username, password: password?.toString() };
            done( null, true );
        };
        createPlatform( { username: 'shared', password: 'sharedpw', mqttOptions: { keepalive: 20 }, accessories: [
            { type: 'switch', name: 'one' }, { type: 'switch', name: 'two' }, { type: 'switch', name: 'own', url }
        ] } );
        await until( () => logins.one && logins.two && logins.own, 'connections' );
        broker.authenticate = authenticate;
        assert.equal( logins.one.username, 'shared' );
        assert.equal( logins.two.password, 'sharedpw' );
        assert.equal( logins.own.username, undefined );
        assert.equal( logins.own.password, undefined );
        assert.notEqual( logins.one.id, logins.two.id );
    } );

    test( 'platform: settings form shows each accessory as one list entry', () => {
        const list = require( '../../config.schema.json' ).layout.find( ( item ) => item.key === 'accessories' );
        assert.equal( list.items.length, 1 );
        assert.equal( list.items[ 0 ].type, 'fieldset' );
    } );

    test( 'platform: MQTT logging can be enabled for all accessories', async () => {
        createPlatform( { logMqtt: true, accessories: [ { type: 'switch', name: 'logged', logMqtt: false, topics: { getOn: 'logged/get' } } ] } );
        await send( 'logged/get', 'true' );
        await until( () => messages.some( ( m ) => m.startsWith( '[logged] Received MQTT: logged/get' ) ), 'log message' );
    } );

    test( 'platform: sensor has no value until a valid one is received', async () => {
        for( const [ type, topic, characteristic, bad, good, value, extra ] of [
            [ 'smokeSensor', 'getSmokeDetected', C.SmokeDetected, 'offline', 'false', 0 ],
            [ 'carbonMonoxideSensor', 'getCarbonMonoxideDetected', C.CarbonMonoxideDetected, 'x', 'NORMAL', 0 ],
            [ 'leakSensor', 'getLeakDetected', C.LeakDetected, '', 'true', 1 ],
            [ 'temperatureSensor', 'getCurrentTemperature', C.CurrentTemperature, 'nan', '0', 0 ],
            [ 'lockMechanism', 'getLockCurrentState', C.LockCurrentState, 'x', 'S', 1 ],
            [ 'garageDoorOpener', 'getCurrentDoorState', C.CurrentDoorState, 'x', 'C', 1 ],
            [ 'garageDoorOpener', 'getDoorMoving', C.CurrentDoorState, 'x', 'false', 0 ],
            [ 'lightbulb-Dimmable', 'getBrightness', C.On, 'x', '0', false, { setBrightness: 'unknown/set' } ]
        ] ) {
            const t = `unknown/${type}/${topic}`;
            const charac = createStrict( { type, name: t, topics: { [ topic ]: t, ...extra } } )( characteristic );
            let notified = 0;
            charac.on( 'change', ( change ) => {
                notified += change.reason === 'event' ? 1 : 0;
            } );
            assert.equal( await read( charac ), undefined, `${t} before first message` );
            await send( t, bad );
            await sleep( 50 );
            assert.equal( await read( charac ), undefined, `${t} after invalid message` );
            await send( t, good );
            await until( () => notified > 0, `${t} notification` );
            assert.equal( await read( charac ), value, t );
        }
    } );

    test( 'platform: first value is only a change if it differs, and is counted once', async () => {
        const eve = ( id ) => `E863F${id}-079E-48FF-8F27-9C2605A29F52`;
        for( const [ type, topic, characteristic ] of [
            [ 'contactSensor', 'getContactSensorState', C.ContactSensorState ],
            [ 'motionSensor', 'getMotionDetected', C.MotionDetected ],
            [ 'switch', 'getOn', C.On ]
        ] ) {
            for( const [ first, changes ] of [ [ 'false', 0 ], [ 'true', 1 ] ] ) {
                const t = `firstvalue/${type}/${first}`;
                const [ accessory ] = createPlatform( { accessories: [ { type, name: t.replaceAll( '/', ' ' ), history: true, topics: { [ topic ]: t } } ] } );
                const find = ( uuid ) => accessory.getServices().flatMap( ( s ) => s.characteristics ).find( ( c ) => c.UUID === uuid );
                const opened = find( eve( '129' ) );
                const openedBefore = opened && opened.value;
                let notified = 0;
                find( characteristic.UUID ).on( 'change', ( change ) => {
                    notified += change.reason === 'event' ? 1 : 0;
                } );
                await send( t, first );
                await until( () => notified > 0, `${t} notification` );
                assert.equal( Boolean( find( eve( '11A' ) ) ), changes > 0, `${t}: last activation` );
                if( opened ) {
                    assert.equal( opened.value - openedBefore, changes, `${t}: times opened` );
                }
            }
        }
    } );

    test( 'platform: light has no value until it is received', async () => {
        const light = createStrict( { type: 'lightbulb', name: 'plight', topics: { getHSV: 'plight/get', setHSV: 'plight/set' } } );
        assert.equal( await read( light( C.Hue ) ), undefined );
        await send( 'plight/get', '0,0,100' );
        await until( () => light( C.On ).value === true, 'on' );
        await sleep( 20 );
        assert.equal( await read( light( C.On ) ), true );
        assert.equal( await read( light( C.Hue ) ), 0 );
        assert.equal( await read( light( C.Brightness ) ), 100 );
    } );

    test( 'platform: sensor without a topic has no value', async () => {
        assert.equal( await read( createStrict( { type: 'smokeSensor', name: 'no topic' } )( C.SmokeDetected ) ), undefined );
    } );

    test( 'platform: commands fail without a connection, and are not sent later', async () => {
        const on = createStrict( { type: 'switch', name: 'late', topics: { setOn: 'late/set' } } )( C.On );
        assert.equal( await setFromHomeKit( on, true ), false );
        let ready = false;
        for( let i = 0; i < 100 && !ready; i++ ) {
            await sleep( 30 );
            ready = await setFromHomeKit( on, false );
        }
        assert.ok( ready, 'command succeeds once connected' );
        await until( () => published.some( ( p ) => p.topic === 'late/set' ), 'publish' );
        assert.deepEqual( [ ...new Set( published.filter( ( p ) => p.topic === 'late/set' ).map( ( p ) => p.message ) ) ], [ 'false' ] );
        assert.equal( await read( on ), false );
    } );

    test( 'platform: value is not trusted after a long time without a connection', () => {
        const ctx = { mqttClient: {}, disconnectedAt: null };
        assert.equal( mqttlib.isConnectionLost( ctx ), false );
        ctx.disconnectedAt = Date.now() - 5000;
        assert.equal( mqttlib.isConnectionLost( ctx ), false );
        ctx.disconnectedAt = Date.now() - 61000;
        assert.equal( mqttlib.isConnectionLost( ctx ), true );
    } );

    test( 'platform: accessory with invalid settings is kept, without values', async () => {
        const topics = { getOn: 'kept/get', setOn: 'kept/set' };
        const badUrl = createStrict( { type: 'switch', name: 'kept url', url: 'mqtt://localhost:99999', topics } )( C.On );
        assert.equal( await read( badUrl ), undefined );
        assert.equal( await setFromHomeKit( badUrl, true ), false );
        const badApply = createStrict( { type: 'switch', name: 'kept apply',
            topics: { ...topics, getOn: { topic: 'kept/get', apply: 'return (' } } } )( C.On );
        assert.equal( await read( badApply ), undefined );
        assert.ok( messages.some( ( m ) => m.includes( '[kept apply] Ignoring topic [kept/get]' ) ) );
    } );

    test( 'accessory plugin still reports defaults and accepts commands without a connection', async () => {
        const offline = { url: 'mqtt://127.0.0.1:1' };
        const smoke = create( { type: 'smokeSensor', name: 'old smoke', topics: { getSmokeDetected: 'old/smoke' }, ...offline } );
        assert.equal( await read( smoke.get( C.SmokeDetected ) ), 0 );
        const on = create( { type: 'switch', name: 'old switch', topics: { setOn: 'old/set' }, ...offline } ).get( C.On );
        assert.equal( await setFromHomeKit( on, true ), true );
    } );

    test( 'error in a codec does not stop Homebridge', async () => {
        fs.writeFileSync( path.join( storage, 'broken.js' ), 'exports.init = () => ( { decode() { throw new Error( "oops" ); }, encode: ( m ) => m } );' );
        create( { type: 'switch', name: 'codec', codec: 'broken.js', topics: { getOn: 'codec/get' } } );
        await send( 'codec/get', 'true' );
        await until( () => messages.some( ( m ) => /^codec: Error while processing .*codec\/get.*oops/.test( m ) ), 'log message' );
    } );

    test( 'color light turned on by the device is shown as on', async () => {
        for( const [ set, get, message ] of [ [ 'setHSV', 'getHSV', '10,20,100' ], [ 'setRGB', 'getRGB', '255,0,0' ] ] ) {
            const on = create( { type: 'lightbulb', name: get, topics: { [ set ]: `${get}/set`, [ get ]: `${get}/get` } } ).get( C.On );
            await send( `${get}/get`, message );
            await until( () => on.value === true, `${get} to turn on` );
        }
    } );
};

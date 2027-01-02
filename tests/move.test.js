// Tests for moving accessories to platforms
'use strict';

const { test } = require( 'node:test' );
const assert = require( 'node:assert/strict' );
const fs = require( 'node:fs' );
const os = require( 'node:os' );
const path = require( 'node:path' );
const { getOldAccessories, moveAccessories, moveInFile } = require( '../homebridge-ui/move.js' );

const bridge = ( n, name ) => ( { username: `0E:00:00:00:00:0${n}`, port: 5000 + n, ...( name && { name } ) } );
const old = ( name, _bridge, more ) => ( { accessory: 'mqttthing', type: 'switch', name, ...more, ...( _bridge && { _bridge } ) } );
const config = {
    bridge: { name: 'H', pin: '1' },
    accessories: [ { accessory: 'Other', name: 'x' }, old( 'a', bridge( 1, 'One' ), { topics: { getOn: { topic: 't', apply: 'x' } }, password: 'p' } ),
        old( 'b' ), old( 'c', bridge( 2, 'Two' ) ), old( 'd', { ...bridge( 2 ), username: '0e:00:00:00:00:02' } ), old( 'e', bridge( 3 ) ), old( 'f' ) ],
    platforms: [ { platform: 'config' }, { platform: 'mqttthing', name: 'P', accessories: [ { type: 'switch', name: 'z' } ] } ],
    plugins: [ 'x' ]
};

test( 'move: accessories are moved to a platform for each bridge, and nothing else changes', () => {
    const before = JSON.stringify( config );
    const moved = moveAccessories( config );
    assert.equal( JSON.stringify( config ), before );
    const { accessories, platforms, ...others } = moved;
    assert.deepEqual( others, { bridge: config.bridge, plugins: config.plugins } );
    assert.deepEqual( accessories, [ config.accessories[ 0 ] ] );
    assert.deepEqual( platforms.slice( 0, 2 ), config.platforms );
    assert.deepEqual( platforms.slice( 2 ).map( ( p ) => [ p.platform, p.name, p._bridge, p.accessories.map( ( a ) => a.name ) ] ), [
        [ 'mqttthing', 'One', bridge( 1, 'One' ), [ 'a' ] ],
        [ 'mqttthing', 'MQTTThing', undefined, [ 'b', 'f' ] ],
        [ 'mqttthing', 'Two', bridge( 2, 'Two' ), [ 'c', 'd' ] ],
        [ 'mqttthing', 'e', bridge( 3, 'e' ), [ 'e' ] ] ] );
    assert.deepEqual( platforms[ 2 ].accessories[ 0 ], { type: 'switch', name: 'a', topics: { getOn: { topic: 't', apply: 'x' } }, password: 'p' } );
    assert.equal( getOldAccessories( moved ).accessories.length, 0 );
} );

test( 'move: refused if accessories could be lost', () => {
    for( const [ accessories, platforms, message ] of [
        [ [ old( 'a' ), old( 'a' ) ], [], /more than one/ ],
        [ [ old( 'a' ) ], [ { platform: 'mqttthing', name: 'P', accessories: [ { name: 'a' } ] } ], /more than one/ ],
        [ [ old( 'a', bridge( 1 ) ) ], [ { platform: 'mqttthing', name: 'P', _bridge: bridge( 1 ) } ], /child bridge/ ],
        [ [ old( undefined ) ], [], /no name/ ],
        [ [ old( 'a', undefined, { type: undefined } ) ], [], /no type/ ],
        [ [ { ...old( 'a' ), accessory: 'homebridge-mqttthing.mqttthing' } ], [], /rooms/ ],
        [ [], [], /no accessories/ ]
    ] ) {
        assert.throws( () => moveAccessories( { accessories, platforms } ), message );
    }
    assert.deepEqual( getOldAccessories( { accessories: [ old( 'a' ), old( 'a', bridge( 1 ) ) ] } ).problems, [] );
    assert.deepEqual( getOldAccessories( {} ), { accessories: [], problems: [] } );
} );

test( 'move: file is backed up and replaced, also through a link', () => {
    const dir = fs.mkdtempSync( path.join( os.tmpdir(), 'mqttthing-move-' ) );
    try {
        const content = JSON.stringify( config );
        fs.writeFileSync( path.join( dir, 'real.json' ), content, { mode: 0o600 } );
        fs.symlinkSync( 'real.json', path.join( dir, 'config.json' ) );
        const { backup, platforms } = moveInFile( path.join( dir, 'config.json' ), dir );
        assert.match( backup, /^config\.json\.\d+$/ );
        assert.equal( fs.readFileSync( path.join( dir, 'backups/config-backups', backup ), 'utf8' ), content );
        assert.deepEqual( JSON.parse( fs.readFileSync( path.join( dir, 'real.json' ) ) ), moveAccessories( config ) );
        assert.equal( fs.statSync( path.join( dir, 'real.json' ) ).mode & 0o777, 0o600 );
        assert.ok( fs.lstatSync( path.join( dir, 'config.json' ) ).isSymbolicLink() );
        assert.equal( platforms.length, 5 );

        // nothing is changed when it can't be moved
        const after = fs.readFileSync( path.join( dir, 'real.json' ), 'utf8' );
        assert.throws( () => moveInFile( path.join( dir, 'config.json' ), dir ), /no accessories/ );
        assert.equal( fs.readFileSync( path.join( dir, 'real.json' ), 'utf8' ), after );
        assert.deepEqual( fs.readdirSync( dir ).sort(), [ 'backups', 'config.json', 'real.json' ] );
        assert.equal( fs.readdirSync( path.join( dir, 'backups/config-backups' ) ).length, 1 );
    } finally {
        fs.rmSync( dir, { recursive: true, force: true } );
    }
} );

test( 'the name of a child bridge is shown for all accessories on it', () => {
    const config = { accessories: [
        { accessory: 'mqttthing', type: 'switch', name: 'a', _bridge: { username: '0E:00:00:00:00:01', name: 'Shared' } },
        { accessory: 'mqttthing', type: 'switch', name: 'b', _bridge: { username: '0e:00:00:00:00:01' } },
        { accessory: 'mqttthing', type: 'switch', name: 'c', _bridge: { username: '0E:00:00:00:00:02' } },
        { accessory: 'mqttthing', type: 'switch', name: 'd' }
    ] };
    assert.deepEqual( getOldAccessories( config ).accessories.map( ( { bridge } ) => bridge ), [ 'Shared', 'Shared', '0E:00:00:00:00:02', undefined ] );
} );

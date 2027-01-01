// MQTT Thing settings page: move accessories from the accessories section of config.json to platforms
//
// HomeKit identifies an accessory by its bridge, the name "mqttthing" and the name of the accessory. All three stay the same,
// so accessories keep their rooms and automations.

'use strict'; // eslint-disable-line

const fs = require( 'fs' );
const path = require( 'path' );

const pluginAlias = 'mqttthing';
const fullAlias = `homebridge-mqttthing.${pluginAlias}`;

const isObject = ( value ) => typeof value === 'object' && value !== null && !Array.isArray( value );
const getList = ( value ) => Array.isArray( value ) ? value : [];
const isOld = ( block ) => isObject( block ) && block.accessory === pluginAlias;

//! Identify the bridge of an accessory or platform. Homebridge ignores the case of the username.
const getBridge = ( { _bridge } ) => isObject( _bridge ) ? String( _bridge.username ).toUpperCase() : '';

//! Get the old accessories, and the reasons why they can't be moved
function getOldAccessories( config ) {
    const platforms = getList( config.platforms ).filter( ( block ) => isObject( block ) && block.platform === pluginAlias );
    const used = new Set( platforms.flatMap( ( platform ) => getList( platform.accessories ).filter( isObject )
        .map( ( accessory ) => JSON.stringify( [ getBridge( platform ), accessory.uuid_base || accessory.name ] ) ) ) );
    const problems = [];
    // only one of the accessories on a child bridge needs to have its name
    const bridgeNames = new Map( getList( config.accessories ).filter( ( block ) => isOld( block ) && isObject( block._bridge ) && block._bridge.name )
        .map( ( block ) => [ getBridge( block ), block._bridge.name ] ) );

    const accessories = getList( config.accessories ).filter( isOld ).map( ( accessory ) => {
        const { name, type, uuid_base: uuidBase, _bridge } = accessory;
        const id = JSON.stringify( [ getBridge( accessory ), uuidBase || name ] );
        if( typeof name !== 'string' || !name.trim() ) {
            problems.push( 'An accessory has no name.' );
        } else if( !type ) {
            problems.push( `"${name}" has no type.` );
        } else if( used.has( id ) ) {
            problems.push( `There is more than one accessory called "${name}" on the same bridge.` );
        }
        used.add( id );
        return { name, type, bridge: isObject( _bridge ) ? bridgeNames.get( getBridge( accessory ) ) || _bridge.username : undefined };
    } );

    for( const platform of platforms ) {
        if( getBridge( platform ) && getList( config.accessories ).some( ( a ) => isOld( a ) && getBridge( a ) === getBridge( platform ) ) ) {
            problems.push( `The child bridge of the platform "${platform.name}" is also used by accessories outside of it.` );
        }
    }
    // saving the settings page would change the HomeKit IDs of these
    if( getList( config.accessories ).some( ( block ) => isObject( block ) && block.accessory === fullAlias ) ) {
        problems.push( `Accessories with "accessory": "${fullAlias}" can't be moved without losing their rooms and automations.` );
    }
    return { accessories, problems };
}

//! Get a configuration with all old accessories moved to platforms. There can only be one platform on a child bridge,
//! so there is a platform for each bridge.
function moveAccessories( config ) {
    const { accessories, problems } = getOldAccessories( config );
    if( problems.length ) {
        throw new Error( problems.join( ' ' ) );
    }
    if( !accessories.length ) {
        throw new Error( 'There are no accessories to move.' );
    }

    const platforms = new Map();
    for( const block of config.accessories.filter( isOld ) ) {
        const { accessory: platform, _bridge, ...settings } = block;
        const bridge = getBridge( block );
        if( !platforms.has( bridge ) ) {
            platforms.set( bridge, { platform, name: 'MQTTThing', ...( bridge && { _bridge: { ..._bridge } } ), accessories: [] } );
        }
        platforms.get( bridge ).accessories.push( settings );
    }

    for( const platform of platforms.values() ) {
        if( platform._bridge ) {
            // keep the name of the bridge, which otherwise depends on its accessories
            platform.name = platform._bridge.name ||
                ( platform.accessories.length === 1 ? platform.accessories[ 0 ].name : 'homebridge-mqttthing' );
            platform._bridge.name = platform.name;
        }
    }

    return {
        ...config,
        accessories: config.accessories.filter( ( block ) => !isOld( block ) ),
        platforms: [ ...getList( config.platforms ), ...platforms.values() ]
    };
}

//! Write a file so that it's never incomplete, e.g. if the power fails
function writeFile( file, content ) {
    const target = fs.realpathSync( file );
    const { mode: fullMode, uid, gid } = fs.statSync( target );
    const mode = fullMode & 0o7777;
    const temporary = `${target}.mqttthing-${process.pid}.tmp`;
    try {
        const handle = fs.openSync( temporary, 'wx', mode );
        try {
            fs.writeFileSync( handle, content );
            fs.fchmodSync( handle, mode );
            if( process.getuid && ( process.getuid() !== uid || fs.fstatSync( handle ).gid !== gid ) ) {
                fs.fchownSync( handle, uid, gid );
            }
            fs.fsyncSync( handle );
        } finally {
            fs.closeSync( handle );
        }
        fs.renameSync( temporary, target );
    } catch( ex ) {
        fs.rmSync( temporary, { force: true } );
        if( ![ 'EBUSY', 'EXDEV', 'EPERM', 'EACCES' ].includes( ex.code ) ) {
            throw ex;
        }
        // the file can't be replaced (e.g. if only the file itself is mounted in a container), but there is a backup
        fs.writeFileSync( target, content );
    }
}

//! Move the accessories in config.json, after making a backup which the Homebridge UI can restore.
//! Returns the name of the backup, and the platforms of this plugin.
function moveInFile( configPath, storagePath ) {
    const content = fs.readFileSync( configPath, 'utf8' );
    const config = moveAccessories( JSON.parse( content ) );

    const backupPath = path.join( storagePath, 'backups', 'config-backups' );
    fs.mkdirSync( backupPath, { recursive: true } );
    const backup = path.join( backupPath, `config.json.${Date.now()}` );
    fs.writeFileSync( backup, content, { flag: 'wx', mode: fs.statSync( configPath ).mode & 0o7777 } );

    writeFile( configPath, JSON.stringify( config, null, 4 ) );
    return { backup: path.basename( backup ), platforms: config.platforms.filter( ( block ) => isObject( block ) && block.platform === pluginAlias ) };
}

module.exports = { getOldAccessories, moveAccessories, moveInFile };

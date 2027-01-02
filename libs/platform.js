// MQTT Thing Accessory plugin for Homebridge
// Platform, containing a list of accessories

'use strict'; // eslint-disable-line

// Settings of the platform which apply to all accessories without their own
const sharedSettings = [ 'codec' ];

// Settings which belong to a broker, so they are only shared with accessories which don't have their own URL
const brokerSettings = [ 'url', 'username', 'password', 'mqttOptions', 'mqttPubOptions' ];

const isObject = ( value ) => typeof value === 'object' && value !== null && !Array.isArray( value );
const isSet = ( value ) => value !== undefined && value !== null && value !== '';

//! Make a log for an accessory, which starts each message with the accessory's name like Homebridge does for accessory plugins
function makeLog( log, name ) {
    const withName = ( fn ) => ( message, ...args ) => fn.call( log, `[${name}] ${message}`, ...args );
    const accessoryLog = withName( log );
    for( const level of [ 'info', 'warn', 'error', 'debug', 'success' ] ) {
        accessoryLog[ level ] = withName( log[ level ] || log );
    }
    return accessoryLog;
}

//! Get the configuration of an accessory, including settings shared by the platform
function makeAccessoryConfig( platformConfig, accessoryConfig ) {
    // copied, as each accessory changes its configuration (e.g. to add its own MQTT client ID)
    const config = structuredClone( accessoryConfig );
    const shared = isSet( config.url ) ? sharedSettings : [ ...sharedSettings, ...brokerSettings ];
    for( const key of shared ) {
        if( isObject( platformConfig[ key ] ) ) {
            config[ key ] = { ...structuredClone( platformConfig[ key ] ), ...config[ key ] };
        } else if( !isSet( config[ key ] ) && isSet( platformConfig[ key ] ) ) {
            config[ key ] = platformConfig[ key ];
        }
    }
    // not overridden by false, as the settings form saves that for every accessory
    config.logMqtt = Boolean( config.logMqtt || platformConfig.logMqtt );
    if( !isObject( config.topics ) ) {
        config.topics = {};
    }
    return config;
}

//! Make the platform class, which creates its accessories using makeThing()
function makePlatform( makeThing ) {
    return class MqttThingPlatform {

        constructor( log, config, api ) {
            this.log = log;
            this.config = config || {};
            this.api = api;
        }

        //! Called by Homebridge to get the accessories
        accessories( callback ) {
            callback( this.createAccessories() );
        }

        createAccessories() {
            const { log, config, api } = this;
            const configs = config.accessories;
            if( configs === undefined || configs === null ) {
                return [];
            }
            if( !Array.isArray( configs ) ) {
                log.error( 'The accessories setting must be a list - no accessories created' );
                return [];
            }

            const names = new Set();
            const accessories = [];
            configs.forEach( ( accessoryConfig, index ) => {
                if( !isObject( accessoryConfig ) || typeof accessoryConfig.name !== 'string' || !accessoryConfig.name.trim() ) {
                    log.error( `Ignoring accessory ${index + 1}, as it has no name` );
                    return;
                }
                const { name, uuid_base: uuidBase } = accessoryConfig;
                const id = uuidBase || name;
                if( names.has( id ) ) {
                    log.error( `Ignoring accessory ${index + 1}, as there is already an accessory called "${name}"` );
                    return;
                }
                names.add( id );

                try {
                    const thing = makeThing( makeLog( log, name ), makeAccessoryConfig( config, accessoryConfig ), api, true );
                    accessories.push( Object.assign( thing, { name, 'uuid_base': uuidBase } ) );
                } catch( ex ) {
                    log.error( `Ignoring accessory "${name}", as it can't be created: ${ex}` );
                }
            } );
            return accessories;
        }
    };
}

module.exports = makePlatform;

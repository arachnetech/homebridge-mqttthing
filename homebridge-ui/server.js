// MQTT Thing settings page: server part, run by the Homebridge UI while the page is open

'use strict'; // eslint-disable-line

const fs = require( 'fs' );
const { getOldAccessories, moveInFile } = require( './move' );

( async() => {
    let utils;
    try {
        utils = await import( '@homebridge/plugin-ui-utils' );
    } catch( ex ) {
        // the page waits for this. It also works without a server, but can't move accessories.
        console.error( `Moving accessories isn't available: ${ex.code || ex.name}` );
        process.send( { action: 'ready', payload: { server: false } } );
        return;
    }

    //! Run a function, passing on only messages which are safe to show (an error from JSON.parse() may contain passwords)
    const request = ( fn ) => () => {
        try {
            return fn();
        } catch( ex ) {
            throw new utils.RequestError( ex instanceof SyntaxError ? 'config.json is not valid JSON' : ex.message );
        }
    };

    class Server extends utils.HomebridgePluginUiServer {
        constructor() {
            super();
            this.onRequest( '/old-accessories', request( () =>
                getOldAccessories( JSON.parse( fs.readFileSync( this.homebridgeConfigPath, 'utf8' ) ) ) ) );
            this.onRequest( '/move', request( () => moveInFile( this.homebridgeConfigPath, this.homebridgeStoragePath ) ) );
            this.ready();
        }
    }
    new Server(); // eslint-disable-line no-new
} )();

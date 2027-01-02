// MQTT Thing settings page
/* global homebridge, mqttthing */

'use strict'; // eslint-disable-line

( async() => {
    const $ = ( id ) => document.getElementById( id );
    const { splitSchema, applyForm, toForm, getTypes, getProblems, keepId, isObject } = mqttthing;

    const forms = splitSchema( await homebridge.getPluginConfigSchema() );
    const types = getTypes( forms.accessory );

    let platforms;
    let savedNames; // names with which the accessories were saved, as HomeKit identifies them by name (in the order of each list)
    let hasChanges = false;
    let form = null;
    let jsonError = null;
    let old = { accessories: [], problems: [] }; // accessories outside of a platform

    function setPlatforms( blocks ) {
        platforms = blocks.length ? blocks : [ { platform: 'mqttthing', name: 'MQTTThing' } ];
        for( const platform of platforms ) {
            platform.accessories = ( Array.isArray( platform.accessories ) ? platform.accessories : [] ).filter( isObject );
        }
        savedNames = platforms.map( ( platform ) => platform.accessories.map( ( accessory ) => accessory.name ) );
    }

    //! Pass the configuration to the Homebridge UI, which saves it when the user clicks Save
    async function sendConfig() {
        // It merges each platform with the previous one at the same position, which would keep settings (and child bridges)
        // which were removed. So remove all platforms first.
        homebridge.updatePluginConfig( [] );
        await homebridge.updatePluginConfig( platforms );
    }

    async function update() {
        hasChanges = true;
        await sendConfig();
        const isValid = !jsonError && platforms.every( ( platform ) => !getProblems( platform.accessories ).some( Boolean ) );
        if( isValid ) {
            homebridge.enableSaveButton();
        } else {
            homebridge.disableSaveButton();
        }
    }

    //! Close the form, after any change which the user has just made was received (Homebridge UI passes them on after 100 ms)
    async function closeForm() {
        if( form ) {
            const closing = form;
            form = null;
            await new Promise( ( resolve ) => setTimeout( resolve, 250 ) );
            closing.end();
        }
    }

    function makeElement( tag, className, text ) {
        const element = document.createElement( tag );
        element.className = className;
        element.textContent = text || '';
        return element;
    }

    function makeButton( className, text, onClick ) {
        const button = makeElement( 'button', `btn ${className}`, text );
        button.type = 'button';
        button.addEventListener( 'click', ( event ) => {
            event.stopPropagation();
            onClick();
        } );
        return button;
    }

    //! Make a button which must be clicked twice
    function makeDeleteButton( onDelete ) {
        let isConfirmed = false;
        const button = makeButton( 'btn-sm btn-outline-danger ms-2', 'Delete', () => {
            if( isConfirmed ) {
                onDelete();
                update();
                showList();
            }
            isConfirmed = true;
            button.textContent = 'Click again to delete';
        } );
        return button;
    }

    function showPage( id ) {
        for( const page of [ 'list', 'edit', 'move' ] ) {
            $( page ).hidden = page !== id;
        }
    }

    function getTypeName( type ) {
        return types.get( type ) || String( type || 'No type' );
    }

    function makeAccessoryRow( platformIndex, index, problem ) {
        const { accessories } = platforms[ platformIndex ];
        const accessory = accessories[ index ];
        const row = makeElement( 'div', 'list-group-item d-flex align-items-center mqttthing-row' );
        const open = () => editAccessory( platformIndex, index );
        const text = makeButton( 'btn-link text-start text-decoration-none me-auto p-0 text-break', '', open );
        text.append( makeElement( 'strong', 'd-block', String( accessory.name || 'No name' ) ),
            makeElement( 'span', 'small', getTypeName( accessory.type ) ) );
        row.append( text );
        if( problem ) {
            row.append( makeElement( 'span', 'badge text-bg-warning mx-2', problem ) );
        }
        row.append( makeDeleteButton( () => {
            accessories.splice( index, 1 );
            savedNames[ platformIndex ].splice( index, 1 );
        } ) );
        row.addEventListener( 'click', open );
        return row;
    }

    //! Make the part of the list for a platform. Each child bridge has its own platform.
    function makePlatformGroup( platform, platformIndex ) {
        const group = makeElement( 'section', 'mb-4' );
        const header = makeElement( 'div', 'd-flex align-items-center flex-wrap mb-2' );
        const title = makeElement( 'h6', 'mb-0 me-auto text-break' );
        if( platforms.length > 1 ) {
            title.textContent = String( platform.name || 'MQTTThing' );
            title.append( makeElement( 'span', 'small fw-normal ms-2', platform._bridge ? '(child bridge)' : '(main bridge)' ) );
        }
        header.append( title,
            makeButton( 'btn-sm btn-secondary ms-2', 'MQTT server', () => editPlatform( platformIndex ) ),
            makeButton( 'btn-sm btn-primary ms-2', 'Add accessory', () => {
                platform.accessories.push( {} );
                savedNames[ platformIndex ].push( undefined );
                update();
                editAccessory( platformIndex, platform.accessories.length - 1 );
            } ) );
        if( platforms.length > 1 && !platform.accessories.length ) {
            header.append( makeDeleteButton( () => {
                platforms.splice( platformIndex, 1 );
                savedNames.splice( platformIndex, 1 );
            } ) );
        }

        const list = makeElement( 'div', 'list-group' );
        const problems = getProblems( platform.accessories );
        list.append( ...platform.accessories.map( ( accessory, index ) => makeAccessoryRow( platformIndex, index, problems[ index ] ) ) );
        if( !platform.accessories.length ) {
            list.append( makeElement( 'p', 'mb-0', 'No accessories yet.' ) );
        }
        group.append( header, list );
        return group;
    }

    function showList() {
        showPage( 'list' );
        const count = old.accessories.length;
        $( 'old' ).hidden = !count;
        $( 'old-text' ).textContent = `${count === 1 ? '1 accessory was' : `${count} accessories were`} set up in version 1. ` +
            'They keep working, but can only be edited here after moving them.';
        $( 'platforms' ).replaceChildren( ...platforms.map( makePlatformGroup ) );
    }

    function showMove() {
        showPage( 'move' );
        $( 'move-list' ).replaceChildren( ...old.accessories.map( ( { name, type, bridge } ) =>
            makeElement( 'li', '', `${name || 'No name'} (${getTypeName( type )})${bridge ? `, on child bridge ${bridge}` : ''}` ) ) );
        const problems = hasChanges ? [ 'Save your other changes first, and then open this page again.' ] : old.problems;
        $( 'move-problem' ).hidden = !problems.length;
        $( 'move-problem' ).textContent = problems.join( ' ' );
        $( 'confirm-move' ).disabled = problems.length > 0;
    }

    async function move() {
        $( 'confirm-move' ).disabled = true;
        homebridge.showSpinner();
        try {
            const result = await homebridge.request( '/move' );
            const count = old.accessories.length;
            old = { accessories: [], problems: [] };
            // the Homebridge UI still has the configuration from before, which it would save
            setPlatforms( result.platforms );
            await sendConfig();
            $( 'moved' ).textContent = `${count === 1 ? '1 accessory was' : `${count} accessories were`} moved. ` +
                `Click Save, and then restart Homebridge. The backup is called ${result.backup}.`;
            $( 'moved' ).hidden = false;
            showList();
        } catch( ex ) {
            $( 'move-problem' ).hidden = false;
            $( 'move-problem' ).textContent = `The accessories were not moved: ${ex.message || 'unknown error'}`;
        } finally {
            homebridge.hideSpinner();
        }
    }

    //! Edit a part of the configuration in a form or as JSON. get() and set() access the configuration.
    function edit( { definition, get, set, getTitle, getProblem, jsonOnly } ) {
        showPage( 'edit' );

        function showState() {
            $( 'title' ).textContent = getTitle();
            const problem = jsonError || getProblem();
            $( 'problem' ).hidden = !problem;
            $( 'problem' ).textContent = problem || '';
        }

        function showNote( text ) {
            $( 'note' ).hidden = !text;
            $( 'note' ).textContent = text || '';
        }

        function showForm() {
            $( 'json' ).hidden = true;
            $( 'toggle' ).textContent = 'Edit as JSON';
            $( 'toggle' ).onclick = showJson;
            const original = get();
            const hasApply = Object.values( original.topics || {} ).some( isObject );
            showNote( hasApply && 'Some topics have an apply function, which is kept. To see or change it, use "Edit as JSON".' );
            form = homebridge.createForm( definition, toForm( original, definition.schema ) );
            form.onChange( ( edited ) => {
                set( applyForm( original, edited, definition ) );
                showState();
                update();
            } );
        }

        async function showJson() {
            await closeForm();
            $( 'toggle' ).textContent = 'Edit in the form';
            $( 'toggle' ).onclick = () => {
                if( !jsonError ) {
                    showForm();
                }
            };
            showNote( jsonOnly() && 'This type of accessory can only be edited as JSON.' );
            $( 'toggle' ).hidden = jsonOnly();
            $( 'json' ).hidden = false;
            $( 'json' ).value = JSON.stringify( get(), null, 4 );
            $( 'json' ).oninput = () => {
                try {
                    const value = JSON.parse( $( 'json' ).value );
                    jsonError = isObject( value ) ? null : 'This must be a JSON object, in { }';
                    if( !jsonError ) {
                        set( value );
                        $( 'toggle' ).hidden = jsonOnly();
                    }
                } catch( ex ) {
                    jsonError = 'This is not valid JSON yet, so it is not used';
                }
                showState();
                update();
            };
        }

        $( 'toggle' ).hidden = false;
        $( 'back' ).onclick = async() => {
            await closeForm();
            jsonError = null;
            update();
            showList();
        };
        showState();
        if( jsonOnly() ) {
            showJson();
        } else {
            showForm();
        }
    }

    function editAccessory( platformIndex, index ) {
        const { accessories } = platforms[ platformIndex ];
        const savedName = savedNames[ platformIndex ][ index ];
        edit( {
            definition: forms.accessory,
            get: () => accessories[ index ],
            set: ( value ) => {
                accessories[ index ] = keepId( value, savedName );
            },
            getTitle: () => String( accessories[ index ].name || 'New accessory' ),
            getProblem: () => getProblems( accessories )[ index ],
            jsonOnly: () => Boolean( accessories[ index ].type ) && !types.has( accessories[ index ].type )
        } );
    }

    function editPlatform( platformIndex ) {
        // these aren't shown as JSON
        const split = () => {
            const { platform, accessories, _bridge, ...settings } = platforms[ platformIndex ];
            return { settings, fixed: { platform, accessories, ...( _bridge && { _bridge } ) } };
        };
        edit( {
            definition: forms.platform,
            get: () => split().settings,
            set: ( value ) => {
                platforms[ platformIndex ] = { ...value, ...split().fixed };
            },
            getTitle: () => 'MQTT server settings',
            getProblem: () => undefined,
            jsonOnly: () => false
        } );
    }

    $( 'show-move' ).addEventListener( 'click', showMove );
    $( 'cancel-move' ).addEventListener( 'click', showList );
    $( 'confirm-move' ).addEventListener( 'click', move );

    setPlatforms( await homebridge.getPluginConfig() );
    try {
        old = await homebridge.request( '/old-accessories' );
    } catch( ex ) {
        // moving isn't available
    }
    showList();
} )();

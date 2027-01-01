// MQTT Thing settings page
/* global homebridge, mqttthing */

'use strict'; // eslint-disable-line

( async() => {
    const $ = ( id ) => document.getElementById( id );
    const { splitSchema, applyForm, toForm, getTypes, getProblems, keepId, isObject } = mqttthing;

    const forms = splitSchema( await homebridge.getPluginConfigSchema() );
    const types = getTypes( forms.accessory );

    let platforms = await homebridge.getPluginConfig();
    if( !platforms.length ) {
        platforms = [ { platform: 'mqttthing', name: 'MQTTThing' } ];
    }
    for( const platform of platforms ) {
        platform.accessories = ( Array.isArray( platform.accessories ) ? platform.accessories : [] ).filter( isObject );
    }

    // names with which the accessories were saved, as HomeKit identifies them by name (in the order of each list)
    const savedNames = platforms.map( ( platform ) => platform.accessories.map( ( accessory ) => accessory.name ) );

    let current = 0; // platform
    let form = null;
    let jsonError = null;

    //! Pass the configuration to Homebridge, which saves it when the user clicks Save
    async function update() {
        await homebridge.updatePluginConfig( platforms );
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

    function showList() {
        $( 'edit' ).hidden = true;
        $( 'list' ).hidden = false;

        $( 'platform' ).hidden = platforms.length < 2;
        $( 'platform' ).replaceChildren( ...platforms.map( ( platform, index ) => {
            const option = makeElement( 'option', '', platform.name || `Platform ${index + 1}` );
            option.value = index;
            option.selected = index === current;
            return option;
        } ) );

        const { accessories } = platforms[ current ];
        const problems = getProblems( accessories );
        $( 'no-accessories' ).hidden = accessories.length > 0;
        $( 'accessories' ).replaceChildren( ...accessories.map( ( accessory, index ) => {
            const row = makeElement( 'div', 'list-group-item d-flex align-items-center mqttthing-row' );
            const text = makeElement( 'button', 'btn btn-link text-start text-decoration-none me-auto p-0 text-break' );
            text.type = 'button';
            text.append( makeElement( 'strong', 'd-block', String( accessory.name || 'No name' ) ),
                makeElement( 'span', 'small', types.get( accessory.type ) || String( accessory.type || 'No type' ) ) );
            row.append( text );
            if( problems[ index ] ) {
                row.append( makeElement( 'span', 'badge text-bg-warning mx-2', problems[ index ] ) );
            }
            const remove = makeElement( 'button', 'btn btn-sm btn-outline-danger ms-2', 'Delete' );
            remove.type = 'button';
            remove.addEventListener( 'click', ( event ) => {
                event.stopPropagation();
                if( remove.dataset.confirm ) {
                    accessories.splice( index, 1 );
                    savedNames[ current ].splice( index, 1 );
                    update();
                    showList();
                } else {
                    remove.dataset.confirm = 'true';
                    remove.textContent = 'Click again to delete';
                }
            } );
            row.append( remove );
            row.addEventListener( 'click', () => editAccessory( index ) );
            return row;
        } ) );
    }

    //! Edit a part of the configuration in a form or as JSON. get() and set() access the configuration.
    function edit( { definition, get, set, getTitle, getProblem, jsonOnly } ) {
        $( 'list' ).hidden = true;
        $( 'edit' ).hidden = false;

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

    function editAccessory( index ) {
        const { accessories } = platforms[ current ];
        const savedName = savedNames[ current ][ index ];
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

    function editPlatform() {
        // these aren't shown as JSON
        const split = () => {
            const { platform, accessories, _bridge, ...settings } = platforms[ current ];
            return { settings, fixed: { platform, accessories, ...( _bridge && { _bridge } ) } };
        };
        edit( {
            definition: forms.platform,
            get: () => split().settings,
            set: ( value ) => {
                platforms[ current ] = { ...value, ...split().fixed };
            },
            getTitle: () => 'MQTT server settings',
            getProblem: () => undefined,
            jsonOnly: () => false
        } );
    }

    $( 'platform' ).addEventListener( 'change', () => {
        current = Number( $( 'platform' ).value );
        showList();
    } );
    $( 'edit-platform' ).addEventListener( 'click', editPlatform );
    $( 'add' ).addEventListener( 'click', () => {
        platforms[ current ].accessories.push( {} );
        savedNames[ current ].push( undefined );
        update();
        editAccessory( platforms[ current ].accessories.length - 1 );
    } );

    showList();
} )();

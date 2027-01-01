// MQTT Thing settings page: conversion between the configuration and the settings form
//
// The form only knows the settings in config.schema.json, and drops all others. So only what the user changed in the
// form is written to the configuration, and everything else is kept as it was.

'use strict'; // eslint-disable-line

( function( root ) {

    const isObject = ( value ) => typeof value === 'object' && value !== null && !Array.isArray( value );
    const isEmpty = ( value ) => value === undefined || value === null || value === '' ||
        ( typeof value === 'object' && Object.keys( value ).length === 0 );
    const isEqual = ( a, b ) => JSON.stringify( a ) === JSON.stringify( b );

    //! Convert a configured value to one which the form can show, or undefined if it can't
    function toForm( value, schema ) {
        if( value === undefined || value === null ) {
            return undefined;
        }
        switch( schema.type ) {
            case 'object': {
                if( !isObject( value ) ) {
                    return undefined;
                }
                const result = {};
                for( const key of Object.keys( schema.properties || {} ) ) {
                    const converted = toForm( value[ key ], schema.properties[ key ] );
                    if( converted !== undefined ) {
                        result[ key ] = converted;
                    }
                }
                return result;
            }
            case 'array': {
                if( !Array.isArray( value ) ) {
                    return undefined;
                }
                const result = value.map( ( item ) => toForm( item, schema.items ) );
                return result.includes( undefined ) ? undefined : result;
            }
            case 'string':
                if( isObject( value ) ) {
                    // topic with an apply function
                    return typeof value.topic === 'string' ? value.topic : undefined;
                }
                return Array.isArray( value ) ? undefined : String( value );
            case 'integer':
            case 'number': {
                const number = typeof value === 'string' && value.trim() ? Number( value ) : value;
                return Number.isFinite( number ) ? number : undefined;
            }
            case 'boolean':
                return typeof value === 'boolean' ? value : undefined;
            default:
                return undefined;
        }
    }

    //! Get the original configuration with the changes made in the form.
    //! isShown( path, schema ) tells whether the form shows a setting, as it also leaves out the ones it doesn't show.
    function fromForm( original, edited, schema, isShown, path = '' ) {
        const shown = toForm( original, schema );

        if( schema.type === 'object' && ( original === undefined || isObject( original ) ) ) {
            const result = { ...original };
            for( const key of Object.keys( schema.properties || {} ) ) {
                const value = fromForm( result[ key ], isObject( edited ) ? edited[ key ] : undefined, schema.properties[ key ],
                    isShown, path ? `${path}.${key}` : key );
                if( value === undefined ) {
                    delete result[ key ];
                } else {
                    result[ key ] = value;
                }
            }
            return original === undefined && isEmpty( result ) ? undefined : result;
        }

        if( isEqual( shown, edited ) ) {
            return original;
        }
        if( shown === undefined ) {
            // the form sets these by itself
            const unset = schema.default !== undefined ? schema.default : ( schema.type === 'boolean' ? false : undefined );
            return isEmpty( edited ) || isEqual( edited, unset ) ? original : edited;
        }
        if( isEmpty( edited ) ) {
            return isShown( path, schema ) ? undefined : original;
        }
        if( isObject( original ) ) {
            return { ...original, topic: edited };
        }
        if( Array.isArray( original ) && Array.isArray( edited ) && edited.length === original.length ) {
            return edited.map( ( item, index ) => isEqual( item, shown[ index ] ) ? original[ index ] :
                ( isObject( original[ index ] ) && isObject( item ) ? { ...original[ index ], ...item } : item ) );
        }
        return edited;
    }

    //! Get all settings in a form layout
    function getLayoutKeys( layout ) {
        return layout.flatMap( ( item ) => typeof item === 'string' ? [ item ] :
            [ ...( item.key ? [ item.key ] : [] ), ...getLayoutKeys( item.items || [] ) ] );
    }

    //! Make the isShown function for an accessory type. All conditions in the schema are about the type, and some about history.
    function makeIsShown( layout, edited ) {
        const keys = getLayoutKeys( layout );
        return ( path, schema ) => {
            if( !keys.some( ( key ) => key === path || key.startsWith( `${path}[]` ) || key.startsWith( `${path}.` ) ) ) {
                return false;
            }
            const condition = ( schema.condition && schema.condition.functionBody ) || '';
            const types = condition.match( /\[([^\]]*)\]\.includes\(\s*\w+\.type\s*\)/ );
            if( types && !types[ 1 ].split( ',' ).some( ( type ) => type.trim().slice( 1, -1 ) === edited.type ) ) {
                return false;
            }
            return !/\.history\b/.test( condition ) || Boolean( edited.history );
        };
    }

    //! Split config.schema.json into the forms for the platform and for a single accessory
    function splitSchema( pluginSchema ) {
        const { accessories, ...properties } = pluginSchema.schema.properties;
        const list = pluginSchema.layout.find( ( item ) => item.key === 'accessories' );
        const forOne = ( value ) => JSON.parse( JSON.stringify( value )
            .replaceAll( 'accessories[].', '' )
            .replaceAll( 'model.accessories[ [].concat( arrayIndices )[ 0 ] ] || {}', 'model' ) );
        return {
            platform: {
                schema: { ...pluginSchema.schema, properties },
                layout: pluginSchema.layout.filter( ( item ) => item !== list )
            },
            accessory: { schema: forOne( accessories.items ), layout: forOne( list.items[ 0 ].items ) }
        };
    }

    //! Apply the data from a form to a configuration
    function applyForm( original, edited, form ) {
        return fromForm( original, edited, form.schema, makeIsShown( form.layout, edited ) );
    }

    //! Get the types which can be edited in the form
    function getTypes( form ) {
        return new Map( form.schema.properties.type.oneOf.map( ( { title, enum: [ type ] } ) => [ type, title ] ) );
    }

    //! Keep the HomeKit ID of an accessory which was saved with another name
    function keepId( accessory, savedName ) {
        if( savedName && accessory.name && accessory.name !== savedName && !accessory.uuid_base ) {
            return { ...accessory, 'uuid_base': savedName };
        }
        return accessory;
    }

    //! Get what's wrong with each accessory in a list, or undefined
    function getProblems( accessories ) {
        const ids = accessories.map( ( accessory ) => accessory.uuid_base || accessory.name );
        return accessories.map( ( accessory, index ) => {
            if( typeof accessory.name !== 'string' || !accessory.name.trim() ) {
                return 'Enter a name';
            }
            if( !accessory.type ) {
                return 'Select a type';
            }
            if( accessories.some( ( other, i ) => i !== index && other.name === accessory.name ) ) {
                return 'Another accessory has the same name';
            }
            if( ids.indexOf( ids[ index ] ) !== index ) {
                return 'Another accessory has the same HomeKit ID';
            }
            return undefined;
        } );
    }

    const api = { toForm, splitSchema, applyForm, getTypes, getProblems, getLayoutKeys, keepId, isObject };
    if( typeof module !== 'undefined' ) {
        module.exports = api;
    } else {
        root.mqttthing = api;
    }
} )( this );

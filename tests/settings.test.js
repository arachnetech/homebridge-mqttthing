// Tests for the settings page: what the user doesn't change must be kept exactly
'use strict';

const { test } = require( 'node:test' );
const assert = require( 'node:assert/strict' );
const pluginSchema = require( '../config.schema.json' );
const { splitSchema, applyForm, toForm, getTypes, getProblems, getLayoutKeys, keepId } = require( '../homebridge-ui/public/merge.js' );

const forms = splitSchema( pluginSchema );
const clone = ( value ) => JSON.parse( JSON.stringify( value ) );

// what the form returns after the user changes something
function change( original, makeChange = () => {}, form = forms.accessory ) {
    const edited = clone( toForm( original, form.schema ) );
    makeChange( edited );
    return applyForm( original, edited, form );
}

const applied = {
    type: 'switch', name: 'Applied', 'uuid_base': 'Old', validate: false, caption: 'x', onValue: 1, offValue: false, unknown: { a: [ 1 ] },
    topics: { getOn: { topic: 'b/get', apply: 'return message;' }, setOn: 'b/set', getOther: 'other' },
    mqttOptions: { keepalive: 20, ca: 'x' }, startPub: { a: 'b' }, history: true, historyOptions: { size: 100, other: 1 }, doorValues: [ 0, 1 ]
};

test( 'settings: nothing is changed or added by opening the form', () => {
    for( const original of [ applied, { type: 'custom', name: 'c', services: [ { type: 'switch' } ] }, {}, { topics: null, type: 5 } ] ) {
        assert.deepEqual( change( original ), original );
        // the form adds these by itself
        assert.deepEqual( change( original, ( edited ) => {
            for( const [ key, schema ] of Object.entries( forms.accessory.schema.properties ) ) {
                if( edited[ key ] === undefined ) {
                    edited[ key ] = { boolean: schema.default ?? false, object: {}, array: [], string: '' }[ schema.type ];
                }
            }
            edited.mqttPubOptions = { retain: false };
        } ), original );
    }
} );

test( 'settings: a change only affects its own setting', () => {
    assert.deepEqual( change( applied, ( e ) => {
        e.name = 'New';
    } ), { ...applied, name: 'New' } );
    assert.deepEqual( change( applied, ( e ) => {
        e.topics.getOn = 'new/get';
    } ).topics, { ...applied.topics, getOn: { topic: 'new/get', apply: 'return message;' } } );
    assert.deepEqual( change( applied, ( e ) => {
        e.mqttOptions.keepalive = 5;
        e.onValue = 'ON';
    } ), { ...applied, mqttOptions: { keepalive: 5, ca: 'x' }, onValue: 'ON' } );
    assert.equal( change( applied, ( e ) => {
        e.confirmationIndicateOffline = false;
    } ).confirmationIndicateOffline, false );
} );

test( 'settings: cleared settings are removed', () => {
    const { topics } = change( applied, ( e ) => {
        delete e.topics.getOn;
        e.topics.setOn = '';
    } );
    assert.deepEqual( topics, { getOther: 'other' } );
    assert.equal( change( { type: 'switch', name: 'a', topics: { getOn: 'b' } }, ( e ) => {
        delete e.topics;
    } ).topics.getOn, undefined );
} );

test( 'settings: settings which the form does not show are kept', () => {
    // the form leaves these out
    const result = change( applied, ( e ) => {
        e.type = 'temperatureSensor';
        delete e.topics.getOn;
        delete e.topics.setOn;
        delete e.doorValues;
    } );
    assert.deepEqual( result, { ...applied, type: 'temperatureSensor' } );
} );

test( 'settings: new accessory', () => {
    assert.deepEqual( applyForm( {}, { type: 'smokeSensor', name: 'n', logMqtt: false, topics: { getSmokeDetected: 't' } }, forms.accessory ),
        { type: 'smokeSensor', name: 'n', topics: { getSmokeDetected: 't' } } );
} );

test( 'settings: platform', () => {
    const original = { name: 'P', url: 'mqtt://a', mqttOptions: { keepalive: 5 }, codec: 'x' };
    assert.deepEqual( change( original, ( e ) => {
        e.url = 'mqtt://b';
        e.logMqtt = true;
    }, forms.platform ), { ...original, url: 'mqtt://b', logMqtt: true } );
} );

test( 'settings: renamed accessory keeps its HomeKit ID', () => {
    assert.deepEqual( keepId( { name: 'b' }, 'a' ), { name: 'b', 'uuid_base': 'a' } );
    assert.deepEqual( keepId( { name: 'a' }, 'a' ), { name: 'a' } );
    assert.deepEqual( keepId( { name: 'b' }, undefined ), { name: 'b' } );
    assert.deepEqual( keepId( { name: 'b', 'uuid_base': 'c' }, 'a' ), { name: 'b', 'uuid_base': 'c' } );
} );

test( 'settings: problems are found', () => {
    const a = { name: 'a', type: 'switch' };
    assert.deepEqual( getProblems( [ a, { name: 'b', type: 'custom' } ] ), [ undefined, undefined ] );
    assert.ok( getProblems( [ {} ] )[ 0 ] );
    assert.ok( getProblems( [ { name: 'a' } ] )[ 0 ] );
    assert.ok( getProblems( [ a, a ] ).every( Boolean ) );
    assert.ok( getProblems( [ a, { name: 'b', type: 'switch', 'uuid_base': 'a' } ] ).some( Boolean ) );
} );

test( 'settings: schema is split into working forms', () => {
    assert.ok( getTypes( forms.accessory ).has( 'switch' ) );
    assert.ok( !JSON.stringify( forms ).includes( 'model.accessories' ) );
    assert.ok( !JSON.stringify( forms ).includes( 'accessories[]' ) );
    assert.ok( getLayoutKeys( forms.accessory.layout ).includes( 'topics.getOn' ) );
    assert.ok( getLayoutKeys( forms.platform.layout ).includes( 'url' ) );
} );

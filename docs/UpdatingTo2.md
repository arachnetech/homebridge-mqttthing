# Updating from version 1 to version 2

You don't have to change anything. After updating, your accessories work as before, with the same rooms and automations in HomeKit.

## What's different after updating

Version 2 adds a **platform**: a list with all accessories, which can share the MQTT server settings. Accessories set up in version 1 aren't in the platform, so:

   * they keep working exactly where they are in `config.json`
   * they aren't shown in the list on the plugin's settings page, and can only be edited in the JSON editor
   * the settings page offers to move them to the platform

Moving is optional. Do it if you want to edit your accessories on the settings page.

## Moving your accessories

Accessories keep their names, rooms and automations, as they stay on the same bridge. Accessories on child bridges stay on them.

1. In the Homebridge UI, go to Plugins, and open the settings of this plugin.
2. Click **Move my accessories**. Check the list, and then click **Move**. A backup of `config.json` is made first. Note its name, which is shown afterwards.
3. Click **Save**.
4. If a message offers to restart child bridges, click **Close**. That restart isn't enough after moving accessories.
5. Restart Homebridge with the power button in the menu.

If accessories can't be moved, the page shows why, and nothing is changed. For example, accessories on the same bridge must have different names.

To move accessories by hand, see [Moving accessories to the platform](Configuration.md#moving-accessories-to-the-platform).

## What's different after moving

Accessories in the platform only show what is really known:

   * After a restart, they show **No Response** until the first message from the device. Devices which publish their state as retained messages show it immediately.
   * They also show **No Response** after a minute without a connection to the MQTT server, and commands fail instead of being ignored.

If an accessory keeps showing No Response, check that its device publishes to the topics in its settings. See [Differences from separate accessories](Configuration.md#differences-from-separate-accessories).

## Going back

**To undo the move**, open JSON Config in the Homebridge UI, restore the backup from step 2, and then restart Homebridge. This also undoes other changes made to `config.json` since then.

**To go back to version 1 of the plugin**, undo the move first. Version 1 doesn't know the platform, so moved accessories would disappear, and HomeKit could forget their rooms and automations. If you never moved your accessories, you can install version 1 again without changing anything.

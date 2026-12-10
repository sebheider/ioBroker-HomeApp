/**
 * Write-permission analysis for ioBroker.
 *
 * Besides the group rights of a user ("State permissions: write" in the admin), every single object carries
 * its own access control list:
 *
 *   acl: { owner: 'system.user.admin', ownerGroup: 'system.group.administrator', state: 0x664, object: 0x664 }
 *
 * The 12 bits are three octal-like digits for owner / group / others (read = 4, write = 2 per digit, written
 * as hex: 0x664 = owner rw, group rw, others r). A user is checked against exactly one of them:
 *   - the owner of the object             -> owner bits
 *   - a member of the object's ownerGroup -> group bits
 *   - everybody else                      -> others bits
 *
 * Objects created by the admin user (the default) are owned by `administrator` with 0x664, so a user in a
 * different group (e.g. "user") is "others" and may read but not write. The settings page asks
 * `GET /api/iobroker/permissions` (routes/core.js), which checks the datapoints of {@link controlIds} with
 * IoBrokerSource#checkWriteAccess (using {@link analyseWrite}) and offers the script of
 * {@link buildFixScript}: pasted into the ioBroker "javascript" adapter (which runs with full rights), it adds
 * the "others may write" bit to exactly the affected datapoints.
 */

const OWNER_WRITE = 0x200;
const GROUP_WRITE = 0x020;
const OTHERS_WRITE = 0x002;
/** ACL js-controller assumes for a state object without one. */
const DEFAULT_STATE_ACL = 0x664;

/** The built-in administrator account and group of ioBroker: js-controller skips every ACL check for them. */
const ADMIN_USER = 'system.user.admin';
const ADMIN_GROUP = 'system.group.administrator';
const USER_PREFIX = 'system.user.';

/**
 * ioBroker user id for a login name (an id that already has the prefix is kept as it is).
 *
 * @param {unknown} name e.g. `Home App`
 * @returns {string} e.g. `system.user.home_app`
 */
export const userIdOf = (name) => {
  const text = String(name || '').trim();
  if (text.startsWith(USER_PREFIX)) {
    return text;
  }
  return `${USER_PREFIX}${text.toLowerCase().replace(/\s+/g, '_')}`;
};

/**
 * True for the administrator and every member of the administrator group (js-controller grants them everything).
 *
 * @param {string} userId
 * @param {string[]} [groups] ids of the groups the user is a member of
 */
export const isAdministrator = (userId, groups = []) => userId === ADMIN_USER || groups.includes(ADMIN_GROUP);

/**
 * Decides whether a user may write a state.
 *
 * @param {object|undefined} acl object ACL (may be missing = no restriction)
 * @param {string} userId e.g. system.user.homeapp
 * @param {string[]} userGroups ids of the groups the user is a member of
 * @param {boolean} groupsAllowWrite true if one of the user's groups has "state write"
 * @returns {{writable: boolean, reason: 'groups'|'no-acl'|'owner'|'group'|'others'}} the verdict and the
 *   rule that decided it
 */
export function analyseWrite(acl, userId, userGroups, groupsAllowWrite) {
  if (!groupsAllowWrite) {
    return { writable: false, reason: 'groups' };
  }
  if (!acl || acl.state === undefined) {
    return { writable: true, reason: 'no-acl' };
  }
  const state = Number(acl.state);
  if (acl.owner === userId) {
    return { writable: Boolean(state & OWNER_WRITE), reason: 'owner' };
  }
  if (userGroups.includes(acl.ownerGroup)) {
    return { writable: Boolean(state & GROUP_WRITE), reason: 'group' };
  }
  return { writable: Boolean(state & OTHERS_WRITE), reason: 'others' };
}

/** Fields of each device type the app writes to (the others are only read). */
const CONTROL_KEYS = {
  light: ['power', 'brightness', 'color'],
  switch: ['power'],
  thermostat: ['target'],
  blind: ['position'],
  climate: ['power', 'mode', 'target', 'targetHeat', 'targetCool', 'targetAuto', 'fan'],
  heatpump: ['power', 'mode', 'dhwTarget'],
  sensor: [],
  // buttons per command, or one command datapoint that receives a value per command (see client lib/mower.ts)
  mower: ['start', 'pause', 'resume', 'home', 'refresh', 'resetMap', 'station', 'command'],
};

/**
 * All state ids the app writes to (device control fields and scene actions), without duplicates.
 *
 * @param {{devices?: object[], scenes?: object[]}} cfg effective configuration
 * @returns {string[]}
 */
export function controlIds(cfg) {
  const ids = new Set();
  for (const device of cfg.devices || []) {
    for (const key of CONTROL_KEYS[device.type] || []) {
      if (device.states?.[key]) {
        ids.add(device.states[key]);
      }
    }
  }
  for (const scene of cfg.scenes || []) {
    for (const action of scene.actions || []) {
      if (action.state) {
        ids.add(action.state);
      }
    }
  }
  return [...ids];
}

/**
 * Script for the ioBroker "javascript" adapter that grants "others: write" on the given states. It only
 * extends the ACL of objects that lack the bit and logs a summary; nothing is deleted or renamed.
 *
 * @param {string[]} ids state ids
 * @returns {string} JavaScript source to paste into a new script of the javascript adapter
 */
export function buildFixScript(ids) {
  const list = ids.map((id) => `  ${JSON.stringify(id)},`).join('\n');
  const hex = (bits) => `0x${bits.toString(16).padStart(3, '0')}`;
  return `// HomeApp – grant write access to datapoints
// Create this once as a new script in the ioBroker "javascript" adapter and start it (it runs with administrator rights).
// It allows "others" (and therefore the user of the app) to write exactly these ${ids.length} datapoints
// by setting the bit "others write" in their object permissions. Nothing is deleted or renamed.
// After adding new devices in the app, generate the script again and run it once more.
const ids = [
${list}
];

const WRITE_OTHERS = ${hex(OTHERS_WRITE)};
let open = ids.length;
let changed = 0;
let missing = 0;
const done = () => {
  if (--open === 0) log('HomeApp: write access granted on ' + changed + ' datapoints (' + missing + ' not found)');
};

for (const id of ids) {
  getObject(id, (err, obj) => {
    if (err || !obj) {
      missing++;
      log('HomeApp: datapoint not found: ' + id, 'warn');
      return done();
    }
    const state = obj.acl && obj.acl.state !== undefined ? obj.acl.state : ${hex(DEFAULT_STATE_ACL)};
    if (state & WRITE_OTHERS) return done();
    extendObject(id, { acl: { state: state | WRITE_OTHERS } }, (e) => {
      if (e) log('HomeApp: error on ' + id + ': ' + e, 'error');
      else changed++;
      done();
    });
  });
}
`;
}

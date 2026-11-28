// Environment allowlist for child processes (the active game check and the harnesses). Pure: no IO,
// no electron. Only OS variables pass from the user's environment.

// OS keys copied into a child environment, with their canonical casing.
export const OS_ENV_KEYS = Object.freeze([
    'SystemRoot',
    'SystemDrive',
    'windir',
    'ComSpec',
    'PATHEXT',
    'Path',
    'TEMP',
    'TMP',
    'USERPROFILE',
    'USERNAME',
    'USERDOMAIN',
    'HOMEDRIVE',
    'HOMEPATH',
    'APPDATA',
    'LOCALAPPDATA',
    'ProgramData',
    'ProgramFiles',
    'ProgramFiles(x86)',
    'CommonProgramFiles',
    'NUMBER_OF_PROCESSORS',
    'PROCESSOR_ARCHITECTURE',
    'OS'
]);

/**
 * Copy only string values whose key (case-insensitive) is in allowedKeys.
 * The first spelling wins and the original casing is kept. Never mutates baseEnv.
 * @param {Record<string, string|undefined>} baseEnv
 * @param {readonly string[]} allowedKeys
 * @returns {Record<string, string>}
 */
export function pickEnv(baseEnv, allowedKeys) {
    const source = baseEnv && typeof baseEnv === 'object' ? baseEnv : {};
    const allowed = new Set(allowedKeys.map((key) => key.toLowerCase()));
    const result = {};
    const seen = new Set();
    for (const key of Object.keys(source)) {
        const lower = key.toLowerCase();
        if (allowed.has(lower) && !seen.has(lower) && typeof source[key] === 'string') {
            seen.add(lower);
            result[key] = source[key];
        }
    }
    return result;
}

/**
 * Sorted names of keys ending in _API_KEY (case-insensitive). Names only.
 * @param {Record<string, string|undefined>} env
 * @returns {string[]}
 */
export function listApiKeyNames(env) {
    if (!env || typeof env !== 'object') {
        return [];
    }
    return Object.keys(env)
        .filter((key) => key.toLowerCase().endsWith('_api_key'))
        .sort();
}

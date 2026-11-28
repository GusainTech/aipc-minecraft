export const DEFAULT_THEME = 'system';

export function isThemePreference(value) {
    return value === 'dark' || value === 'light' || value === 'system';
}

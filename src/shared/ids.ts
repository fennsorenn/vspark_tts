/** Every node kind, step type, preset and extension is prefixed with the
 *  plugin id so plugins cannot collide with vspark or each other. */
export const PLUGIN_ID = 'tts';

/** Speak a text (node kind and Action step type). */
export const SPEAK_KIND = `${PLUGIN_ID}_speak`;
/** Skip / clear the speech queue (node kind and Action step type). */
export const CONTROL_KIND = `${PLUGIN_ID}_control`;
/** The alert extension's graph node. */
export const ALERT_KIND = `${PLUGIN_ID}_alert`;
/** The alert extension's id (its node in the alert graph is `x_tts_alert`). */
export const ALERT_EXTENSION = `${PLUGIN_ID}_alert`;

/** Account providers (full ids). */
export const OPENAI_PROVIDER = `${PLUGIN_ID}:openai`;
export const ELEVENLABS_PROVIDER = `${PLUGIN_ID}:elevenlabs`;

/** Field commands (SDK 0.2.3): speak a test sentence with the current
 *  settings; download a local voice ahead of its first use. */
export const TEST_VOICE_COMMAND = `${PLUGIN_ID}_test_voice`;
export const DOWNLOAD_VOICE_COMMAND = `${PLUGIN_ID}_download_voice`;

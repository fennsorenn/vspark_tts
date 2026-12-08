/**
 * TEMPORARY: the plugin SDK 0.2.3 (field controls) and 0.2.4 (records
 * control, step input `escape`) additions — vspark 0.18.0 — declared on top
 * of the published 0.2.2 typings. Delete this file, and the `RECORDS` cast in
 * src/shared/settings.ts, when package.json moves to `@vspark/plugin-sdk`
 * `^0.2.4`. (`'records'` itself cannot be added here: `FieldControl` is a type
 * alias.)
 */
import '@vspark/plugin-sdk';

declare module '@vspark/plugin-sdk' {
  interface PluginFieldStatus {
    state: 'missing' | 'busy' | 'ready' | 'error';
    progress?: number;
    action?: string;
    message?: string;
  }
  interface FieldButton {
    id: string;
    icon: 'play' | 'download' | 'refresh';
    label: string;
    when?: (read: (path: string) => unknown) => boolean;
  }
  interface FormField {
    status?: (read: (path: string) => unknown) => string | undefined;
    buttons?: readonly FieldButton[];
    fields?: readonly FormField[];
    newItem?: () => Record<string, unknown>;
    itemLabel?: string;
    addLabel?: string;
  }
  interface CompositeSetting {
    status?: (read: (path: string) => unknown) => string | undefined;
    buttons?: readonly FieldButton[];
    fields?: readonly FormField[];
    newItem?: () => Record<string, unknown>;
    itemLabel?: string;
    addLabel?: string;
  }
  interface StepInput {
    escape?: string;
  }
  interface CommandContext {
    projectId: string;
    locale?: string;
  }
  interface CommandResult {
    audio?: MediaPlayOptions;
    error?: string;
  }
  interface BackendContext {
    readonly status?: { set(id: string, status: PluginFieldStatus | undefined): void };
    readonly commands?: {
      handle(
        id: string,
        fn: (values: Record<string, unknown>, ctx: CommandContext) => CommandResult | void | Promise<CommandResult | void>
      ): () => void;
    };
  }
}

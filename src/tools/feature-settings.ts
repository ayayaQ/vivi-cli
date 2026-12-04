// SPDX-License-Identifier: Apache-2.0
import type { ToolCall, ToolResult } from '@ayayaq/vivi'
import type { ToolExtension } from '@ayayaq/vivi/extensions'

export const FEATURE_SETTINGS_TOOL = 'configure_feature'
export type LaunchFeature = 'memory' | 'skills'
export type DefaultFeature = 'memory_default' | 'session_notes_default'
export type CurrentFeature = LaunchFeature | 'session_notes'
export type FeatureSetting = CurrentFeature | DefaultFeature

export interface FeatureSettingsAccess {
  isAvailable(): boolean
  accountRevision(): string
  onLaunchChange?(setting: LaunchFeature, enabled: boolean): void
  defaults?: {
    read(setting: DefaultFeature): Promise<boolean>
    save(
      setting: DefaultFeature,
      before: boolean,
      enabled: boolean,
      assertCurrent: () => void,
    ): Promise<void>
  }
}

export const featureSettings = {
  memory: {
    label: 'Persistent memory for this launch',
    when: 'after this turn',
    enabledDescription: 'Saved memories will be included in requests to the selected provider.',
  },
  skills: {
    label: 'Skills for this launch',
    when: 'after this turn',
    enabledDescription:
      'Skill metadata and requested skill instructions will be available to the model.',
  },
  session_notes: {
    label: 'Session-note tools for this conversation',
    when: 'after this turn',
    enabledDescription: 'The model can read session notes and request reviewed edits.',
  },
  memory_default: {
    label: 'Persistent memory default',
    when: 'on future full-screen launches',
    enabledDescription: 'Saved memories will be included in requests to the selected provider.',
  },
  session_notes_default: {
    label: 'Session-note tools default',
    when: 'when opening a full-screen conversation',
    enabledDescription: 'The model can read session notes and request reviewed edits.',
  },
} as const satisfies Record<
  FeatureSetting,
  { label: string; when: string; enabledDescription: string }
>

export function createFeatureSettingsExtension(
  settings: readonly FeatureSetting[],
  execute: (
    call: ToolCall,
    setting: FeatureSetting,
    enabled: boolean,
    signal: AbortSignal,
  ) => Promise<ToolResult>,
): { extension: ToolExtension; drain(): Promise<void> } {
  let tail = Promise.resolve()
  return {
    extension: {
      id: 'cli-feature-settings',
      apiVersion: 1,
      tools: [
        {
          definition: {
            name: FEATURE_SETTINGS_TOOL,
            description:
              'Propose a change to a vivi CLI feature setting for human approval. Use when the user wants to change how vivi is configured. Current settings apply after this turn. Defaults are available only where listed. ' +
              settings.map(setting => `${setting}: ${featureSettings[setting].label}.`).join(' '),
            parameters: {
              type: 'object',
              properties: {
                setting: { type: 'string', enum: [...settings] },
                enabled: { type: 'boolean' },
              },
              required: ['setting', 'enabled'],
              additionalProperties: false,
            },
          },
          validateArguments(args) {
            if (
              Object.keys(args).length !== 2 ||
              !settings.includes(args.setting as FeatureSetting) ||
              typeof args.enabled !== 'boolean'
            )
              throw new Error('Choose an available feature setting and give enabled as a boolean')
          },
          execute(call, { signal }) {
            const { setting, enabled } = call.arguments
            const job = tail.then(() =>
              execute(call, setting as FeatureSetting, enabled as boolean, signal),
            )
            tail = job.then(
              () => {},
              () => {},
            )
            return job
          },
        },
      ],
    },
    drain: () => tail,
  }
}

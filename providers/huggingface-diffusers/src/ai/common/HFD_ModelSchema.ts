/**
 * @license
 * Copyright 2026 Steven Roussey <sroussey@gmail.com>
 * SPDX-License-Identifier: Apache-2.0
 */

import type { WithModelPricing } from "@workglow/ai/worker";
import { ModelConfigSchema, ModelRecordSchema } from "@workglow/ai/worker";
import type { DataPortSchemaObject, FromSchema } from "@workglow/util/worker";
import { HF_DIFFUSERS } from "./HFD_Constants";

export const HfDiffusersModelSchema = {
  type: "object",
  properties: {
    provider: {
      const: HF_DIFFUSERS,
      description: "Discriminator: Hugging Face Diffusers.js (WebGPU).",
    },
    provider_config: {
      type: "object",
      description: "Diffusers.js-specific configuration.",
      properties: {
        model_path: {
          type: "string",
          description:
            "Hub repo id the pipeline loads, as Diffusers.js lists it (e.g. 'prism-ml/bonsai-image-ternary-4B-mlx-2bit').",
        },
        revision: {
          type: "string",
          description: "Hub revision (branch, tag or commit) to read. Defaults to the SDK's pin.",
        },
        dtype: {
          type: "string",
          enum: ["float32", "float16", "bfloat16"],
          description: "Compute dtype, where the pipeline accepts one.",
        },
        gguf_file: {
          type: "string",
          description: "GGUF file in the repo to load the denoiser from (GGUF repos only).",
        },
        text_encoder_gguf_file: {
          type: "string",
          description: "GGUF file to load the text encoder from, where the pipeline offers one.",
        },
        cpu_offload: {
          type: "boolean",
          description:
            "Release each component after its stage and upload it again on next use. Lowers peak GPU memory; every call re-reads weights from the local cache.",
        },
        credential_key: {
          type: "string",
          format: "credential",
          description: "Key to look up in the credential store for a Hub token (gated repos).",
          "x-ui-hidden": true,
        },
      },
      required: ["model_path"],
      additionalProperties: false,
    },
  },
  required: ["provider", "provider_config"],
  additionalProperties: true,
} as const satisfies DataPortSchemaObject;

export const HfDiffusersModelRecordSchema = {
  type: "object",
  properties: {
    ...ModelRecordSchema.properties,
    ...HfDiffusersModelSchema.properties,
  },
  required: [...ModelRecordSchema.required, ...HfDiffusersModelSchema.required],
  additionalProperties: false,
} as const satisfies DataPortSchemaObject;

export type HfDiffusersModelRecord = WithModelPricing<
  FromSchema<typeof HfDiffusersModelRecordSchema>
>;

export const HfDiffusersModelConfigSchema = {
  type: "object",
  properties: {
    ...ModelConfigSchema.properties,
    ...HfDiffusersModelSchema.properties,
  },
  required: [...ModelConfigSchema.required, ...HfDiffusersModelSchema.required],
  additionalProperties: false,
} as const satisfies DataPortSchemaObject;

export type HfDiffusersModelConfig = WithModelPricing<
  FromSchema<typeof HfDiffusersModelConfigSchema>
>;

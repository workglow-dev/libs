# @workglow/huggingface-diffusers

On-device image diffusion for Workglow through [Diffusers.js](https://www.npmjs.com/package/@huggingface/diffusers)
(`@huggingface/diffusers`), running on WebGPU in browsers, Node and Bun.

## Install

```sh
bun add @workglow/huggingface-diffusers @huggingface/diffusers
# Node and Bun only:
bun add webgpu fake-indexeddb
```

`webgpu` provides WebGPU on Node and Bun through Dawn, and needs a Vulkan, Metal or D3D12 driver
for a real GPU. `fake-indexeddb` gives the SDK an in-memory weight cache there, which `cpu_offload`
needs and which spares a load from fetching a range twice.

## Register

```ts
// Main thread, run-fns inline
import { registerHuggingFaceDiffusersInline } from "@workglow/huggingface-diffusers/ai-runtime";
await registerHuggingFaceDiffusersInline({ maxPipelines: 1 });

// Or: run-fns in a worker (recommended in a browser)
import { registerHuggingFaceDiffusers } from "@workglow/huggingface-diffusers/ai";
await registerHuggingFaceDiffusers({
  worker: () => new Worker(new URL("./worker.ts", import.meta.url), { type: "module" }),
});
// worker.ts
import { registerHuggingFaceDiffusersWorker } from "@workglow/huggingface-diffusers/ai-runtime";
await registerHuggingFaceDiffusersWorker();
```

Options (`registerHuggingFaceDiffusersInline` / `registerHuggingFaceDiffusersWorker`):

| Option         | Default | Meaning                                                                                 |
| -------------- | ------- | --------------------------------------------------------------------------------------- |
| `maxPipelines` | `1`     | Pipelines kept resident. Idle ones beyond it are disposed, oldest first, before a load. |
| `dawnFlags`    | `[]`    | Dawn toggles for the `webgpu` addon, e.g. `["enable-dawn-features=allow_unsafe_apis"]`. |
| `cacheDir`     | unset   | Folder that keeps model files on Node and Bun. See below.                               |

## Keeping models on disk (Node and Bun)

A browser keeps weights in IndexedDB. Node and Bun have none, so without `cacheDir` a model is
downloaded again by every process and after every unload. With it:

- A model is downloaded once. Later loads read it from disk, and work offline. Shaders are fetched
  when they are first used, so generate once before going offline.
- An interrupted download continues from the ranges it had finished.
- `model.info` reports `is_cached` once a load has completed and its files are still there.
- Weights are not also held in memory, except by a worker that has loaded a `cpu_offload` model.

It works by standing in for the thread's global `fetch`, from the first load on. It answers only for
the Hub files of models this provider loads and for the SDK's shader kernels; every other request
goes through unchanged. A model on a branch such as `main` is checked against the Hub once per load.

Several processes can share a folder. Nothing is evicted: remove models with
`model.download-remove`. No file is written that would leave less than 2 GB free. Files of gated
models are stored like any others, so do not set `cacheDir` where people who may not see each
other's models share a server.

## Model records

```ts
{
  model_id: "diffusers:prism-ml/bonsai-image-ternary-4B-mlx-2bit",
  provider: "HF_DIFFUSERS",
  title: "Bonsai Image (ternary)",
  description: "",
  capabilities: [],
  metadata: {},
  provider_config: {
    model_path: "prism-ml/bonsai-image-ternary-4B-mlx-2bit",
    // revision, dtype, gguf_file, text_encoder_gguf_file, cpu_offload, credential_key
  },
}
```

`ModelSearchTask` lists the checkpoints the installed SDK supports, from its own `SUPPORTED_MODELS`.
Gated repos (Ideogram 4.6, the Black Forest Labs FLUX.3 Klein) need a Hub token from an account that
accepted their terms, through `credential_key` or `HF_TOKEN` on a server.

## Capabilities

| Capability              | Run-fn                                                                         |
| ----------------------- | ------------------------------------------------------------------------------ |
| `image.generation`      | Text to image (Bonsai, Qwen-Image 2.1, FLUX.3 Klein, DreamLite, Ideogram 4.6). |
| `image.editing`         | Qwen-Image condition pictures; Kandinsky ImageSR enhancement and upscaling.    |
| `model.download`        | Loads the pipeline, caching its weights, and leaves it resident.               |
| `model.dispose`         | Unloads the pipeline and frees its GPU memory; the weights stay cached.        |
| `model.download-remove` | Unloads, then deletes the cached weights of every repo the checkpoint reads.   |
| `model.info`            | Residency, cache state, file sizes and GGUF quantizations, with no network.    |
| `model.search`          | The SDK's supported image checkpoints.                                         |

Video (Wan 2.1) and audio (ACE-Step) checkpoints load, cache and unload, but no task drives them yet.

## Lifetime

A pipeline is loaded on first use and kept resident. `model.dispose` is called by the run's
resource scope, so the host's dispose strategy decides how long a pipeline stays warm: the default
releases it when the run ends; `DisposeStrategy.inactivity(ms)` keeps it across runs. Calls on one
pipeline run one at a time, and the provider's GPU queue runs one job at a time by default.

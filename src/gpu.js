// Thin WebGPU helpers: device setup, and passes whose bind groups are wired up by variable name.

export async function initGPU() {
  if (!navigator.gpu) throw new Error('no-webgpu');
  const adapter = await navigator.gpu.requestAdapter({ powerPreference: 'high-performance' });
  if (!adapter) throw new Error('no-adapter');
  const device = await adapter.requestDevice();
  device.addEventListener('uncapturederror', (e) => console.error('[gpu]', e.error.message));
  return { adapter, device };
}

const BINDING = /@binding\((\d+)\)\s*var(?:<[^>]*>)?\s+(\w+)/g;

function reflect(code) {
  return [...code.matchAll(BINDING)].map((m) => ({ binding: +m[1], name: m[2] }));
}

function toResource(r) {
  if (r instanceof GPUBuffer) return { buffer: r };
  if (r instanceof GPUTexture) return r.createView();
  return r; // sampler, texture view, or explicit { buffer, offset, size }
}

export class Pass {
  constructor(device, name, code, desc, constants) {
    this.device = device;
    this.name = name;
    this.vars = reflect(code);
    const module = device.createShaderModule({ code, label: name });
    this.pipeline = desc
      ? device.createRenderPipeline({ label: name, layout: 'auto', ...desc(module) })
      : device.createComputePipeline({ label: name, layout: 'auto', compute: { module, constants } });
  }

  // Every @binding variable in the shader is looked up by name in `res`.
  bind(res) {
    return this.device.createBindGroup({
      label: this.name,
      layout: this.pipeline.getBindGroupLayout(0),
      entries: this.vars.map(({ binding, name }) => {
        if (!res[name]) throw new Error(`${this.name}: missing resource "${name}"`);
        return { binding, resource: toResource(res[name]) };
      }),
    });
  }
}

export const run = (enc, pass, group, x, y = 1) => {
  enc.setPipeline(pass.pipeline);
  enc.setBindGroup(0, group);
  enc.dispatchWorkgroups(x, y);
};

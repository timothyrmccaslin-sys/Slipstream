#!/usr/bin/env python3
"""Write a Cloudflare API deploy script (for the API `execute` sandbox) that uploads the built Worker.

Usage: (cd crates/slipstream-worker && worker-build --release) && python3 scripts/worker_deploy_js.py OUT.js
The generated script uploads build/index.js + build/index_bg.wasm as `slipstream-api`, binds D1 `DB`, keeps existing
secrets, creates SESSION_KEY inside Cloudflare if it is missing (never printed), and enables workers.dev.
"""
import base64, json, sys, os
ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
B = os.path.join(ROOT, "crates", "slipstream-worker", "build")
js = open(os.path.join(B, "index.js")).read()
wasm = base64.b64encode(open(os.path.join(B, "index_bg.wasm"), "rb").read()).decode()
D1 = "d2e66c21-11a1-49e2-85b2-50df91e713f1"
code = """async () => {
  const name = 'slipstream-api';
  const js = %s;
  const wasmB64 = %s;
  const bin = Uint8Array.from(atob(wasmB64), c => c.charCodeAt(0));
  const meta = {
    main_module: 'index.js',
    compatibility_date: '2026-11-01',
    bindings: [
      { type: 'd1', name: 'DB', id: '%s' },
      { type: 'plain_text', name: 'BROADCASTER_LOGIN', text: 'thir13n' },
    ],
    keep_bindings: ['secret_text'],
    observability: { enabled: true },
  };
  const fd = new FormData();
  fd.append('metadata', new Blob([JSON.stringify(meta)], { type: 'application/json' }));
  fd.append('index.js', new Blob([js], { type: 'application/javascript+module' }), 'index.js');
  fd.append('index_bg.wasm', new Blob([bin], { type: 'application/wasm' }), 'index_bg.wasm');
  const up = await cloudflare.request({ method: 'PUT', path: `/accounts/${accountId}/workers/scripts/${name}`, body: fd });
  const sec = await cloudflare.request({ method: 'GET', path: `/accounts/${accountId}/workers/scripts/${name}/secrets` });
  const have = sec.result.map(s => s.name);
  let created = false;
  if (!have.includes('SESSION_KEY')) {
    const b = new Uint8Array(48); crypto.getRandomValues(b);
    const key = btoa(String.fromCharCode(...b)).replace(/\\+/g, '-').replace(/\\//g, '_').replace(/=+$/, '');
    await cloudflare.request({ method: 'PUT', path: `/accounts/${accountId}/workers/scripts/${name}/secrets`, body: { name: 'SESSION_KEY', text: key, type: 'secret_text' } });
    created = true;
  }
  const sd = await cloudflare.request({ method: 'POST', path: `/accounts/${accountId}/workers/scripts/${name}/subdomain`, body: { enabled: true, previews_enabled: false } });
  const sub = await cloudflare.request({ method: 'GET', path: `/accounts/${accountId}/workers/subdomain` });
  return { uploaded: up.success, etag: up.result && up.result.etag, secrets: have, session_key_created: created,
           workers_dev: sd.success, url: `https://${name}.${sub.result.subdomain}.workers.dev` };
}""" % (json.dumps(js), json.dumps(wasm), D1)
open(sys.argv[1], "w").write(code)
print("wrote", sys.argv[1], len(code), "bytes")

import { Render } from '@renderinc/sdk'
const sbx = new Render().sandboxes
const t0 = Date.now()
const s = await sbx.create({ wait: true, timeoutSeconds: 600, idleTimeoutSeconds: 300, name: 'probe' })
console.log('created', s.id, s.status, (Date.now()-t0)+'ms', JSON.stringify(Object.keys(s)))
try {
  const r = await sbx.exec(s.id, 'cat /etc/os-release | head -2; which node git npm curl; node -v; git --version; nproc; free -m | head -2').result()
  console.log(JSON.stringify(r).slice(0,1500))
} finally { await sbx.terminate(s.id); console.log('terminated') }

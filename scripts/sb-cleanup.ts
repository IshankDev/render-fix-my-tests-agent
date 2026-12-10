import { Render } from '@renderinc/sdk'
const s: any = new Render().sandboxes
const g = process.argv[2]
try { await s.deleteGroup(g); console.log('group deleted') } catch (e: any) { console.log('ERR', e.statusCode, String(e.message).slice(0, 300)) }

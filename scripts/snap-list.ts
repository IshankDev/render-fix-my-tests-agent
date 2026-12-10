import { Render } from '@renderinc/sdk'
const s: any = new Render().sandboxes
console.log('snapshots', JSON.stringify(await s.snapshots.list({ sandboxGroupId: process.argv[2] })).slice(0, 400))

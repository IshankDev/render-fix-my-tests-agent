import { Render } from '@renderinc/sdk'
const s: any = new Render().sandboxes
const gs = await s.listGroups({})
for (const g of gs) { const gg = g.sandboxGroup ?? g; console.log('group', gg.id, gg.name); try { console.log(' images', JSON.stringify(await s.images.list({ sandboxGroupId: gg.id })).slice(0, 400)) } catch (e: any) { console.log(e.statusCode) } }
console.log('sandboxes', JSON.stringify(await s.list({})).slice(0, 600))

// Optional paths point to the provisioned, private, immutable inputs of
// an earlier run. Never write into a fixture tree or import it into a build.
import { resolve, dirname } from 'node:path'

export const speakerRoot=resolve(process.env.VOX_BENCH_FIXTURES || '.scratch/speakers')
export const earlierRoot=resolve(process.env.VOX_BENCH_EARLIER || resolve(dirname(speakerRoot),'accuracy'))
export function voice(name:string|number){
  if(!/^\d+$/.test(String(name)))throw Error('Unknown fixture')
  return resolve(earlierRoot,'en-US','voices-dev',String(name)+'.wav')
}

// Redacts any secret env values from strings before they are logged or saved.
const SECRET_VARS = ['RENDER_API_KEY', 'GOOGLE_GENERATIVE_AI_API_KEY', 'GEMINI_API_KEY']
export function scrub(s: string): string {
  let out = s
  for (const v of SECRET_VARS) {
    const val = process.env[v]
    if (val && val.length >= 8) out = out.split(val).join(`[REDACTED:${v}]`)
  }
  return out
}

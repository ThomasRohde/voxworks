import banking from './vocabulary/banking.json' with { type: 'json' }
import it from './vocabulary/it.json' with { type: 'json' }
import meetings from './vocabulary/meetings.json' with { type: 'json' }
import { newId, type Studio } from './schema.ts'
import { domains, tongues, dictionaryKey, dictionaryOf, type Domain, type Tongue } from './vocabulary.ts'

// Each list contains preferred spellings, optionally paired with an exact
// spoken form. Do not infer plurals, repair numbers or expand abbreviations.
const catalogue = { banking, it, meetings }
// Case-only spellings are a small allow-list. A word like "swift", "rest",
// "target" or "Dora" also occurs in ordinary conversation.
const casing = new Set([
  'KYC',
  'AML',
  'IBAN',
  'SEPA',
  'MiFID II',
  'CRR',
  'CRD',
  'IFRS 9',
  'CET1',
  'ECB',
  'EBA',
  'LCR',
  'NSFR',
  'MREL',
  'ICAAP',
  'ILAAP',
  'CIBOR',
  'EURIBOR',
  'MitID',
  'MobilePay',
  'Finanstilsynet',
  'Danmarks Nationalbank',
  'Bankdata',
  'NemKonto',
  'Dankort',
  'API',
  'Kubernetes',
  'DevOps',
  'OAuth',
  'GitHub',
  'ServiceNow',
  'CI/CD',
  'MFA',
  'SSO',
  'HTTPS',
  'TLS',
  'DNS',
  'VPN',
  'SQL',
  'JSON',
  'XML',
  'GraphQL',
  'RBAC',
  'SIEM',
  'DDoS',
  'GDPR',
  'SLA',
  'RTO',
  'RPO',
  'UAT',
  'SaaS',
  'PaaS',
  'IaaS',
  'AWS',
  'VMware',
  'PostgreSQL',
  'SharePoint',
  'OneDrive',
  'Microsoft Teams',
  'Microsoft Entra ID',
  'Azure DevOps',
  'GitLab',
  'GitHub Actions',
  'JavaScript',
  'TypeScript',
  'COBOL',
  'KPI',
  'OKR',
  'PMO',
  'ROI',
  'FTE',
  'CAPEX',
  'OPEX',
  'BPMN',
  'DMN',
])
export function entries(domain: Domain, language: Tongue) {
  const list = catalogue[domain]
  const rows = []
  // Alternate local and international vocabulary so short hint budgets still
  // cover national terminology and English abbreviations in Danish speech.
  for (let i = 0; i < Math.max(list[language].length, list.common.length); i++) {
    for (const entry of [list[language][i], list.common[i]]) {
      if (!entry) continue
      const [to, alias, ...other] = typeof entry === 'string' ? [entry] : entry
      const from = alias ?? (/^[A-Z]{3,6}$/.test(to) ? [...to].join(' ') : to)
      const spellings = from === to ? [] : [from]
      spellings.push(...other)
      if (casing.has(to)) spellings.push(to.toLowerCase())
      rows.push({ from, to, spellings })
    }
  }
  return rows
}

const indexed = new Map(
  domains.flatMap((domain) =>
    tongues.map((lang) => [dictionaryKey(domain, lang), entries(domain, lang)] as const),
  ),
)
export function topicEntries(key: string) {
  return indexed.get(key) ?? []
}

// Keep the full catalogue in the application. Saving a keystroke should
// never serialise hundreds of interchangeable rules into the user's home.
export function selectDictionaries(state: Studio, selected: Set<string>): Studio {
  const profile = state.settings.profile
  const present = new Set<string>()
  const rules = state.rules.map((r) => {
    const key = dictionaryOf(r)
    if (!key || r.profile !== profile) return r
    present.add(key)
    const enabled = selected.has(key)
    return r.enabled === enabled ? r : { ...r, enabled }
  })
  const modified = Date.now()
  for (const domain of domains)
    for (const lang of tongues) {
      const key = dictionaryKey(domain, lang)
      if (!selected.has(key) || present.has(key)) continue
      rules.push({
        from: key,
        to: key,
        id: key + '_' + newId(),
        kind: 'corporate',
        hint: false,
        enabled: true,
        profile,
        language: lang === 'da' ? 'da-DK' : 'en-GB',
        modified,
        uses: 0,
      })
    }
  return rules.length === state.rules.length && rules.every((r, i) => r === state.rules[i])
    ? state
    : { ...state, rules }
}

import type { IDataConnector } from '@oni/adapters'
import { isPgDataError, withReportTx } from './pgReportQueries'
import { buildRecap, recapTheme, usageUnit, type Recap } from './recap'
import {
  queryHasEarlierSales, queryHasPickleball, queryMedicineShare, queryRecapCategories, queryRecapCustomers,
  queryRecapDays, queryRecapHours, queryRecapItems, queryRecapProducts, queryRecapRefunds, queryRecapResources, queryRecapUsage,
} from './recapQueries'

/**
 * Reads one year of sales and builds the recap. Postgres only: other connectors
 * would have to read every order of the year, so they get `unsupported`.
 */
export async function loadRecap(
  connector: IDataConnector,
  opts: { year: number; today: string; industry: string; shopName: string },
): Promise<Recap> {
  const { year, today, industry, shopName } = opts
  const range = { from: `${year}-01-01`, to: `${year + 1}-01-01` }

  const data = await withReportTx(connector, async (tx) => {
    const theme = recapTheme(industry, {
      medicineShare: industry === 'retail' ? await queryMedicineShare(tx) : 0,
      hasPickleball: industry === 'sports_court' ? await queryHasPickleball(tx) : false,
    })
    const byResource = usageUnit(theme) !== null
    return {
      theme,
      hasEarlierSales: await queryHasEarlierSales(tx, range),
      days: await queryRecapDays(tx, range),
      refundsByMonth: await queryRecapRefunds(tx, range),
      hours: await queryRecapHours(tx, range),
      items: await queryRecapItems(tx, range),
      products: byResource || theme === 'pharmacy' ? [] : await queryRecapProducts(tx, range),
      categories: theme === 'pharmacy' ? await queryRecapCategories(tx, range) : [],
      customers: await queryRecapCustomers(tx, range),
      resources: byResource ? await queryRecapResources(tx, range) : [],
    }
  })
  if (!data) return { year, eligible: false, reason: 'unsupported' }

  // Own transaction: one malformed check-in time must cost this number, not the recap
  const unit = usageUnit(data.theme)
  let usage = null
  if (unit) {
    try {
      usage = await withReportTx(connector, (tx) => queryRecapUsage(tx, range, unit))
    } catch (e) {
      if (!isPgDataError(e)) throw e
      console.error('[reports/recap] usage skipped on bad data', e)
    }
  }

  return buildRecap({ year, today, shopName, ...data, usage })
}

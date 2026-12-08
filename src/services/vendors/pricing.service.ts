import type { IVendor, IVendorService } from "../../models/Vendor";
import type { IVendorCategory, IStandardPackage } from "../../models/VendorCategory";
import { round2 } from "../marketplace/pricing.service";

/**
 * Vendor price math. The vendor enters what THEY earn; Tropica's markup is added on top.
 * Standard packages (set by admin per category) carry both sides of the split explicitly.
 *
 * Example (client brief, DJ category):
 *   ≤ 50 guests  "Standard" $300 flat for 5h
 *   > 50 guests  hourly: customer $175/h, DJ $125/h → 5h = $875 / $625 / Tropica $250
 */

export interface PriceOption {
  key: string; // "std:<id>" or "svc:<id>"
  name: string;
  description?: string;
  mode: "flat" | "hourly" | "per_guest" | "quote";
  isStandard: boolean;
  needsQuote: boolean;
  hours: number;
  customerPrice: number;
  vendorPayout: number;
  commission: number;
  /** e.g. "$175/hr × 5h" for the UI. */
  basis: string;
}

export interface EventSpec {
  guests: number;
  hours: number;
}

const pct = (n: unknown) => Math.max(0, Number(n) || 0) / 100;
const money = (n: number) => `$${round2(n).toLocaleString("en-US", { maximumFractionDigits: 2 })}`;

export const markupFor = (vendor: Pick<IVendor, "markupPctOverride">, category: Pick<IVendorCategory, "markupPct">): number =>
  vendor.markupPctOverride != null ? Number(vendor.markupPctOverride) : Number(category.markupPct || 0);

/** Customer price for a vendor payout at a given markup. */
export const withMarkup = (payout: number, markupPct: number) => round2(payout * (1 + pct(markupPct)));

const fits = (minG: number, maxG: number, guests: number) => guests >= (minG || 1) && guests <= (maxG || 100000);

export const priceStandard = (pkg: IStandardPackage, ev: EventSpec): PriceOption => {
  if (pkg.mode === "hourly") {
    const hours = Math.max(pkg.minHours || 1, ev.hours || pkg.hours || 1);
    const customerPrice = round2(pkg.customerPrice * hours);
    const vendorPayout = round2(pkg.vendorPayout * hours);
    return {
      key: `std:${pkg._id}`,
      name: pkg.name,
      description: pkg.description,
      mode: "hourly",
      isStandard: true,
      needsQuote: false,
      hours,
      customerPrice,
      vendorPayout,
      commission: round2(customerPrice - vendorPayout),
      basis: `${money(pkg.customerPrice)}/hr × ${hours}h`
    };
  }
  const extra = Math.max(0, (ev.hours || pkg.hours) - pkg.hours);
  const customerPrice = round2(pkg.customerPrice + extra * (pkg.extraHourCustomer || 0));
  const vendorPayout = round2(pkg.vendorPayout + extra * (pkg.extraHourVendor || 0));
  return {
    key: `std:${pkg._id}`,
    name: pkg.name,
    description: pkg.description,
    mode: "flat",
    isStandard: true,
    needsQuote: false,
    hours: pkg.hours + extra,
    customerPrice,
    vendorPayout,
    commission: round2(customerPrice - vendorPayout),
    basis: extra > 0 && pkg.extraHourCustomer ? `${pkg.hours}h package + ${extra}h extra` : `${pkg.hours}h package`
  };
};

export const priceService = (svc: IVendorService, ev: EventSpec, markupPct: number): PriceOption => {
  const base = {
    key: `svc:${svc._id}`,
    name: svc.name,
    description: svc.description,
    mode: svc.mode,
    isStandard: false
  };
  if (svc.mode === "quote") {
    return { ...base, needsQuote: true, hours: ev.hours, customerPrice: 0, vendorPayout: 0, commission: 0, basis: "Custom quote" };
  }
  let payout = 0;
  let hours = ev.hours;
  let basis = "";
  if (svc.mode === "hourly") {
    hours = Math.max(svc.minHours || 1, ev.hours || 1);
    payout = svc.payout * hours;
    basis = `${money(withMarkup(svc.payout, markupPct))}/hr × ${hours}h`;
  } else if (svc.mode === "per_guest") {
    payout = svc.payout * Math.max(1, ev.guests);
    basis = `${money(withMarkup(svc.payout, markupPct))}/guest × ${ev.guests}`;
  } else {
    const included = svc.includedHours || 0;
    const extra = included > 0 ? Math.max(0, (ev.hours || included) - included) : 0;
    payout = svc.payout + extra * (svc.extraHourPayout || 0);
    hours = included > 0 ? included + extra : ev.hours;
    basis = included > 0 ? (extra > 0 && svc.extraHourPayout ? `${included}h + ${extra}h extra` : `${included}h package`) : "Package";
  }
  const vendorPayout = round2(payout);
  const customerPrice = withMarkup(vendorPayout, markupPct);
  return { ...base, needsQuote: false, hours, customerPrice, vendorPayout, commission: round2(customerPrice - vendorPayout), basis };
};

/** Every option this vendor can offer for an event of this size, cheapest first. */
export const optionsFor = (
  vendor: Pick<IVendor, "rates" | "markupPctOverride">,
  category: Pick<IVendorCategory, "markupPct" | "standardPackages">,
  ev: EventSpec,
  rates: IVendor["rates"] = vendor.rates
): PriceOption[] => {
  const markup = markupFor(vendor, category);
  const out: PriceOption[] = [];
  if (rates?.standardOptIn) {
    for (const pkg of category.standardPackages || []) {
      if (fits(pkg.minGuests, pkg.maxGuests, ev.guests)) out.push(priceStandard(pkg, ev));
    }
  }
  for (const svc of rates?.services || []) {
    if (fits(svc.minGuests, svc.maxGuests, ev.guests)) out.push(priceService(svc, ev, markup));
  }
  return out.sort((a, b) => (a.needsQuote ? 1 : 0) - (b.needsQuote ? 1 : 0) || a.customerPrice - b.customerPrice);
};

/** Customer price after the vendor quotes a payout for a "quote" request. */
export const priceQuote = (vendorPayout: number, markupPct: number) => {
  const payout = round2(vendorPayout);
  const customerPrice = withMarkup(payout, markupPct);
  return { vendorPayout: payout, customerPrice, commission: round2(customerPrice - payout) };
};

export const depositFor = (customerPrice: number, depositPct: number) => {
  const p = Math.min(100, Math.max(1, Number(depositPct) || 100));
  const depositAmount = round2(customerPrice * (p / 100));
  return { depositPct: p, depositAmount };
};

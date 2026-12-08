import VendorCategory, { IProfileField, IStandardPackage } from "../../models/VendorCategory";
import logger from "../../config/logger";

/**
 * Default vendor categories, created once (never overwritten — admin edits win).
 * The DJ standard packages come from the client brief; the ≤50-guest split is a
 * placeholder admin can change in Admin → Vendors → Categories & Pricing.
 */

const opts = (s: string) => s.split("|").map((x) => x.trim());

const CHEF_FIELDS: IProfileField[] = [
  { key: "cuisines", label: "Cuisine specialties", type: "multiselect", required: true, showOnCard: true,
    options: opts("Caribbean|Jamaican|Haitian|Soul Food|Southern|Mexican|Latin|Italian|Mediterranean|American|BBQ|Seafood|Asian Fusion|African|Vegan / Plant-based|Desserts & Pastry") },
  { key: "passion", label: "Your culinary passion / story", type: "textarea", required: true,
    placeholder: "What got you cooking, what you love to make, what guests remember…" },
  { key: "signatureDishes", label: "Signature dishes", type: "textarea", required: true, showOnCard: true, placeholder: "Oxtail, jerk salmon, mac & cheese…" },
  { key: "serviceStyles", label: "Service styles", type: "multiselect", required: true,
    options: opts("Plated dinner|Buffet|Family-style|Live cooking station|Tasting menu|Drop-off catering|Cocktail / passed bites") },
  { key: "dietary", label: "Dietary options you can handle", type: "multiselect",
    options: opts("Vegetarian|Vegan|Halal|Kosher-style|Gluten-free|Nut-free|Dairy-free|Pescatarian") },
  { key: "included", label: "What's included", type: "multiselect",
    options: opts("Groceries / ingredients|Servers|Plates & cutlery|Chafing dishes|Setup|Cleanup|Menu consultation") },
  { key: "kitchenNeeds", label: "Kitchen / equipment needs at the venue", type: "textarea", placeholder: "Power outlets, oven access, prep table…" },
  { key: "foodLicense", label: "Food handler's license / ServSafe", type: "boolean" },
  { key: "insured", label: "Liability insurance", type: "boolean" }
];

const DJ_FIELDS: IProfileField[] = [
  { key: "genres", label: "Music genres", type: "multiselect", required: true, showOnCard: true,
    options: opts("Afrobeats|Dancehall|Reggae|Soca|Hip-Hop|R&B|Top 40|House|Amapiano|Latin / Reggaeton|Old School|Gospel|Kompa|EDM") },
  { key: "eventTypes", label: "Event types", type: "multiselect", options: opts("Birthday|Wedding|Corporate|Baby shower|Sweet 16|Brunch|Club night|Graduation") },
  { key: "mcIncluded", label: "MC / hosting included", type: "boolean", showOnCard: true },
  { key: "equipment", label: "Equipment you bring", type: "multiselect", options: opts("Speakers|Mixer / controller|Wireless mics|Dance lighting|Uplighting|Fog machine|Projector") },
  { key: "setupMinutes", label: "Setup time (minutes)", type: "number" },
  { key: "takesRequests", label: "Takes playlist requests", type: "boolean" },
  { key: "languages", label: "Languages (for MC)", type: "text", placeholder: "English, Spanish, Creole…" }
];

const PHOTO_FIELDS: IProfileField[] = [
  { key: "styles", label: "Photography styles", type: "multiselect", required: true, showOnCard: true,
    options: opts("Candid|Editorial|Portrait|Documentary|Fashion|Photo booth") },
  { key: "editedPhotos", label: "Edited photos delivered (approx.)", type: "number", showOnCard: true },
  { key: "turnaroundDays", label: "Turnaround (days)", type: "number", required: true },
  { key: "extras", label: "Extras", type: "multiselect", options: opts("Second shooter|Drone|Prints|Album|Same-day sneak peeks|Studio lighting") }
];

const VIDEO_FIELDS: IProfileField[] = [
  { key: "deliverables", label: "Deliverables", type: "multiselect", required: true, showOnCard: true,
    options: opts("Highlight reel|Full-length film|Social media reels|Raw footage|Livestream|Same-day edit") },
  { key: "highlightMinutes", label: "Highlight reel length (minutes)", type: "number" },
  { key: "turnaroundDays", label: "Turnaround (days)", type: "number", required: true },
  { key: "extras", label: "Extras", type: "multiselect", options: opts("Drone|Second camera operator|Audio recording|Gimbal / steadicam") }
];

const DJ_STANDARD: IStandardPackage[] = [
  { name: "Tropica Standard DJ", description: "5 hours of music for events up to 50 guests.", minGuests: 1, maxGuests: 50,
    mode: "flat", hours: 5, minHours: 5, customerPrice: 300, vendorPayout: 250, extraHourCustomer: 60, extraHourVendor: 50 },
  { name: "Large Event DJ (51+ guests)", description: "Hourly rate for events over 50 guests.", minGuests: 51, maxGuests: 1000,
    mode: "hourly", hours: 5, minHours: 3, customerPrice: 175, vendorPayout: 125, extraHourCustomer: 0, extraHourVendor: 0 }
];

const DEFAULTS = [
  { name: "DJ & MC", slug: "dj", icon: "music", tagline: "Keep the dance floor full", sortOrder: 1, markupPct: 25, depositPct: 100, profileFields: DJ_FIELDS, standardPackages: DJ_STANDARD },
  { name: "Private Chef", slug: "chef", icon: "chef", tagline: "Restaurant-quality food, cooked for your party", sortOrder: 2, markupPct: 20, depositPct: 50, profileFields: CHEF_FIELDS, standardPackages: [] },
  { name: "Photographer", slug: "photographer", icon: "camera", tagline: "Every moment, beautifully captured", sortOrder: 3, markupPct: 25, depositPct: 100, profileFields: PHOTO_FIELDS, standardPackages: [] },
  { name: "Videographer", slug: "videographer", icon: "video", tagline: "Relive the night in motion", sortOrder: 4, markupPct: 25, depositPct: 100, profileFields: VIDEO_FIELDS, standardPackages: [] }
];

let ensured: Promise<void> | null = null;

/** Create any missing default category. Safe to call on every request; runs once per process. */
export const ensureDefaultCategories = (): Promise<void> => {
  if (!ensured) {
    ensured = (async () => {
      for (const c of DEFAULTS) {
        const exists = await VendorCategory.exists({ slug: c.slug });
        if (!exists) {
          await VendorCategory.create(c);
          logger.info(`[VENDORS] Created default category "${c.name}"`);
        }
      }
    })().catch((err) => {
      ensured = null;
      logger.error("[VENDORS] Could not create default categories", { error: err.message });
    });
  }
  return ensured;
};

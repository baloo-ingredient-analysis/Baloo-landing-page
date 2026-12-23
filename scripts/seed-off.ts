// Seed the catalog from Open Food Facts (Order OFF3) so search feels full on day one instead of
// nearly empty. Each entry is a product NAME; we resolve it to the best OFF match and import it
// (analyse once, cache forever). UK/ES-leaning popular products, including own-brands.
//
//   npm run db:seed-off            # DRY RUN — resolves each name to its OFF match, imports nothing
//   npm run db:seed-off -- --run   # actually import (one Claude analyse per NEW product)
//
// Dry-run first so you can see what each name resolves to before spending. Already-known products are
// reused with no Claude call. Gentle pacing between imports (OFF + our own rate limits).
import { config } from "dotenv";
config({ path: ".env.local" });
config({ path: ".env.development.local" });

import { db } from "../lib/db";
import { searchOffCandidates } from "../lib/openfoodfacts";
import { importOffByBarcode } from "../lib/offImport";

// Curated seed set — recognisable products likely present on OFF with a COMPLETE ingredient list
// (the only ones the gate in searchOffCandidates will keep). Names, not barcodes, so it's easy to
// extend. Mix of national brands + supermarket own-brands, UK/ES (the beta markets). Grouped by the
// categories people actually search; several pestos/pasta sauces first, since "pesto" was the query
// that surfaced the empty-catalog problem. Pure single-ingredient items (water, olive oil, salt,
// spices) are deliberately left out — OFF marks them low-completeness, so the gate drops them.
const SEED: string[] = [
  // Pesto & pasta sauces
  "Sacla Pesto alla Genovese",
  "Barilla Pesto alla Genovese",
  "Buitoni pesto genovese",
  "Hacendado pesto verde",
  "Sacla sun-dried tomato pesto",
  "Dolmio Bolognese sauce",
  "Barilla sugo al basilico",
  "Orlando tomate frito",
  "Hacendado tomate frito",
  "Hacendado salsa boloñesa",
  // Pasta, rice, grains
  "Gallo espaguetis",
  "Barilla Spaghetti n.5",
  "Hacendado macarrones",
  "Gallo tortellini",
  "De Cecco penne rigate",
  "SOS arroz redondo",
  "Brillante vasito de arroz",
  "Hacendado arroz largo",
  "Gallo fideos",
  "Knorr pasta express",
  // Spreads & jam
  "Nutella",
  "Nocilla original",
  "Hacendado crema de cacao",
  "Hero mermelada melocotón",
  "Hacendado mermelada de fresa",
  "Philadelphia original",
  "Hacendado queso crema natural",
  "La Vieja Fábrica mermelada fresa",
  "Hellmann's Real Mayonnaise",
  // Breakfast cereals
  "Kellogg's Corn Flakes",
  "Kellogg's Special K",
  "Nestlé Fitness",
  "Hacendado muesli",
  "Quaker Oats So Simple",
  "Weetabix",
  "Hacendado copos de avena",
  "Kellogg's Choco Krispies",
  "Nestlé Chocapic",
  "Kellogg's Rice Krispies",
  // Dairy & plant-based
  "Oatly Barista",
  "Alpro Soya drink",
  "Alpro yogur de soja natural",
  "Actimel original",
  "Danone yogur natural",
  "Hacendado yogur natural",
  "Activia natural",
  "Milbona yogur natural",
  "President mantequilla",
  "Central Lechera Asturiana leche entera",
  "Hacendado leche entera",
  "Puleva leche semidesnatada",
  "Central Lechera Asturiana nata para cocinar",
  "Yeo Valley natural yogurt",
  // Soft drinks, juices, cocoa
  "Coca-Cola original",
  "Coca-Cola Zero",
  "Fanta naranja",
  "Aquarius limón",
  "Nestea limón",
  "Cola Cao original",
  "Nesquik cacao soluble",
  "Don Simón zumo de naranja",
  "Hacendado néctar de melocotón",
  "Red Bull energy drink",
  "Schweppes tónica",
  "Trina naranja",
  // Snacks & crisps
  "Pringles Original",
  "Lay's clásicas",
  "Hacendado patatas fritas lisas",
  "Doritos Tex Mex",
  "Cheetos Pandilla",
  "Walkers Ready Salted",
  // Biscuits, sweets & chocolate
  "Oreo original",
  "Príncipe chocolate",
  "Galletas Dinosaurus",
  "Chips Ahoy",
  "Hacendado galletas María",
  "Fontaneda Digestive",
  "KitKat",
  "Kinder Bueno",
  "Lindt Excellence 70%",
  "Milka chocolate con leche",
  "Ferrero Rocher",
  "Ben & Jerry's Cookie Dough",
  "Haribo ositos de oro",
  "Cadbury Dairy Milk",
  "McVitie's Digestive",
  "Mr Kipling Angel Slices",
  "Lacasitos",
  "Tosta Rica galletas",
  // Condiments, cooking, stock
  "Heinz Tomato Ketchup",
  "Hacendado mayonesa",
  "Heinz Baked Beans",
  "Avecrem caldo de pollo",
  "Gallina Blanca caldo de pollo",
  "Maggi sazonador",
  "Hacendado tomate triturado",
  "Knorr crema de calabaza",
  "Ybarra salsa césar",
  "Hacendado kétchup",
  // Bread & bakery
  "Bimbo pan de molde",
  "Hacendado pan de molde blanco",
  "Bimbo Silueta",
  "La Bella Easo magdalenas",
  "Hacendado magdalenas",
  "Hovis Soft White Medium",
  // Deli, chilled & pizza
  "Campofrío jamón cocido",
  "Hacendado pavo en lonchas",
  "ElPozo chorizo",
  "Casa Tarradellas pizza barbacoa",
  "Hacendado pizza jamón y queso",
  "Campofrío Pavofrío",
  "Casa Tarradellas empanadillas",
  // Tinned, pulses & ready
  "Hacendado atún en aceite de girasol",
  "Calvo atún claro",
  "Hacendado garbanzos cocidos",
  "Litoral fabada asturiana",
  "Hacendado lentejas cocidas",
  "La Cocinera croquetas de jamón",
  "Hacendado croquetas de jamón",
  "Flora margarina",
  "Tulipán margarina",
  "Hacendado hummus",
  "El Pozo salchichas Frankfurt",
  "Hacendado gazpacho",
  // Desserts & chilled sweet
  "Central Lechera Asturiana batido de chocolate",
  "Pascual batido de chocolate",
  "Danonino",
  "Petit Suisse",
  "Hacendado flan de huevo",
  "Dhul flan",
  "Royal gelatina de fresa",
  "Nestlé La Lechera",
  // UK staples
  "Tesco Baked Beans",
  "Sainsbury's Baked Beans",
  "Branston Baked Beans",
  "Heinz Cream of Tomato Soup",
  "Heinz Spaghetti Hoops",
  "Robinsons Orange Squash",
  "Warburtons Toastie",
  "Jammie Dodgers",
  "Quorn Pieces",
  "Lurpak slightly salted",
  "Marmite",
  "Alpro Soya yogurt",
  "Ambrosia Devon Custard",
  "Nature Valley Crunchy",
  "Belvita desayuno",
  "Tuc crackers",
  "Doritos Nacho Cheese",
];

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

async function main() {
  const run = process.argv.includes("--run");
  const dbi = db();
  if (!dbi) {
    console.error("DATABASE_URL not set — cannot seed.");
    process.exit(1);
  }
  console.log(`${run ? "IMPORTING" : "DRY RUN"} — ${SEED.length} products\n`);

  const tally = { imported: 0, reused: 0, notFound: 0, failed: 0 };
  let firstIter = true;
  for (const name of SEED) {
    // Pace EVERY iteration (not just successful imports) so a run of misses can't hammer OFF's search
    // service into throttling the names that WOULD resolve. Lighter on a dry run (no Claude calls).
    if (!firstIter) await sleep(run ? 1200 : 500);
    firstIter = false;

    const [top] = await searchOffCandidates(name, 3);
    if (!top) {
      console.log(`  [not found]  "${name}"`);
      tally.notFound++;
      continue;
    }
    if (!run) {
      console.log(`  "${name}"  ->  ${top.name}${top.brand ? ` (${top.brand})` : ""}  [${top.barcode}]`);
      continue;
    }
    const res = await importOffByBarcode(top.barcode);
    if (res.ok) {
      console.log(`  [${res.reused ? "reused" : "imported"}]  ${top.name}  /${res.slug}`);
      res.reused ? tally.reused++ : tally.imported++;
    } else {
      console.log(`  [failed: ${res.reason}]  "${name}" (${top.barcode})`);
      tally.failed++;
    }
  }

  if (run) {
    console.log(`\nDone. imported ${tally.imported}, reused ${tally.reused}, not found ${tally.notFound}, failed ${tally.failed}`);
  } else {
    console.log(`\nDry run complete. Re-run with -- --run to import.`);
  }
  process.exit(0);
}
main();

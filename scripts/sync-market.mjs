import fs from "node:fs/promises";
import path from "node:path";

const ROOT = process.cwd();
const DATA_DIR = path.join(ROOT, "public", "data");
const OUTPUT = path.join(DATA_DIR, "market.json");
const CATEGORIES = [
  { id: 3, game: "pokemon", label: "Pokémon" },
  { id: 68, game: "one-piece", label: "One Piece" },
  { id: 86, game: "gundam", label: "Gundam" }
];
const BASE = "https://tcgcsv.com/tcgplayer";
const USER_AGENT = "BigGrinMarketRadar/1.0 (daily catalog and price sync)";
const DELAY_MS = 260;
const PRICE_MOVE_THRESHOLD = 20;
const PRICE_MOVE_MIN_DOLLARS = 1;

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
async function getJson(url, allow404 = false) {
  const response = await fetch(url, { headers: { "User-Agent": USER_AGENT, "Accept": "application/json" } });
  if (allow404 && response.status === 404) return [];
  if (!response.ok) throw new Error(`GET ${url} failed: ${response.status} ${response.statusText}`);
  const body = await response.json();
  if (body.success === false) throw new Error(`TCGCSV returned an unsuccessful response for ${url}`);
  return body.results ?? [];
}
function extended(product, names) {
  const list = product.extendedData ?? [];
  const wanted = new Set(names.map((n) => n.toLowerCase()));
  return list.find((entry) => wanted.has(String(entry.name ?? entry.displayName ?? "").toLowerCase()))?.value ?? "";
}
function makeKey(id, variant) { return `${id}|${variant || "Normal"}`; }
async function readPrevious() {
  const file = process.env.PREVIOUS_MARKET_FILE;
  if (file) {
    try { return JSON.parse(await fs.readFile(file, "utf8")); } catch {}
  }
  const url = process.env.PREVIOUS_MARKET_URL;
  if (url) {
    try {
      const response = await fetch(url, { headers: { "User-Agent": USER_AGENT, "Cache-Control": "no-cache" } });
      if (response.ok) return await response.json();
    } catch (error) {
      console.warn("Previous deployed snapshot was not available:", error.message);
    }
  }
  try { return JSON.parse(await fs.readFile(OUTPUT, "utf8")); }
  catch { return null; }
}
async function main() {
  await fs.mkdir(DATA_DIR, { recursive: true });
  const previous = await readPrevious();
  const prior = new Map([...(previous?.products ?? []), ...(previous?.sealedProducts ?? [])].map((item) => [makeKey(item.id, item.variant), item]));
  const generatedAt = new Date().toISOString();
  let sourceUpdatedAt = null;
  try {
    const response = await fetch("https://tcgcsv.com/last-updated.txt", { headers: { "User-Agent": USER_AGENT } });
    if (response.ok) sourceUpdatedAt = (await response.text()).trim();
  } catch {}
  if (previous?.sourceUpdatedAt && sourceUpdatedAt && previous.sourceUpdatedAt === sourceUpdatedAt && previous?.sealedCatalogVersion === 4 && Array.isArray(previous?.sealedProducts)) {
    await fs.writeFile(OUTPUT, JSON.stringify(previous));
    console.log("TCGCSV source build is unchanged; keeping the previous market snapshot.");
    return;
  }
  const products = [];
  const sealedProducts = [];
  const latestSets = [];
  const failures = [];

  for (const category of CATEGORIES) {
    let groups;
    try { groups = await getJson(`${BASE}/${category.id}/groups`); }
    catch (error) { failures.push(`${category.label} groups: ${error.message}`); continue; }
    latestSets.push(...groups.filter((group) => group.publishedOn).map((group) => ({
      game: category.game, gameLabel: category.label, id: group.groupId, name: group.name,
      code: group.abbreviation ?? "", releaseDate: group.publishedOn, supplemental: Boolean(group.isSupplemental)
    })));
    const starterSetName = /starter\s*deck|start\s*deck|structure\s*deck|battle\s*deck|battle\s*academy|my\s*first\s*battle|preconstructed/i;
    const sealedEligibleSetIds = new Set(groups
      .filter((group) => {
        const name = group.name ?? "";
        if (/^POP\s+Series/i.test(name)) return false;
        if (/^Miscellaneous Cards & Products$/i.test(name)) return false;
        if (!group.publishedOn && !starterSetName.test(name)) return false;
        if (starterSetName.test(name)) return true;
        if (category.game === "pokemon") return String(group.publishedOn) >= "2024-04-05";
        return !/\b(promotional?|promo|demo|prerelease)\b/i.test(name);
      })
      .map((group) => Number(group.groupId)));
    for (const group of groups) {
      try {
        await sleep(DELAY_MS);
        const catalog = await getJson(`${BASE}/${category.id}/${group.groupId}/products`, true);
        if (!catalog.length) continue;
        await sleep(DELAY_MS);
        const prices = await getJson(`${BASE}/${category.id}/${group.groupId}/prices`, true);
        const byProduct = new Map();
        for (const price of prices) {
          const id = Number(price.productId);
          if (!byProduct.has(id)) byProduct.set(id, []);
          byProduct.get(id).push(price);
        }
        for (const product of catalog) {
          const number = extended(product, ["Number", "Card Number", "Card #"]);
          const rarity = extended(product, ["Rarity"]);
          const productName = product.name ?? "Unknown product";
          if (!number && !rarity) {
            const starterDeckLike = /\b(starter\s*deck|start\s*deck|structure\s*deck|league\s*battle\s*deck|deluxe\s*battle\s*deck|battle\s*academy|my\s*first\s*battle)\b/i.test(`${group.name} ${productName}`);
            const groupName = group.name ?? "";
            const nonCardProduct = !number && !rarity;
            const sealedSetEligible = sealedEligibleSetIds.has(Number(group.groupId)) ||
              (starterDeckLike && Boolean(group.publishedOn) && !/\b(promotional?|promo|demo|prerelease)\b/i.test(groupName) && !/^Miscellaneous Cards & Products$/i.test(groupName));
            if (nonCardProduct && sealedSetEligible) {
              const priceRows = byProduct.get(Number(product.productId)) ?? [];
              const rows = priceRows.length ? priceRows : [null];
              for (const price of rows) {
                const variant = price?.subTypeName || "Normal";
                const old = prior.get(makeKey(product.productId, variant));
                const current = price?.marketPrice !== null && price?.marketPrice !== undefined && Number.isFinite(Number(price.marketPrice)) ? Number(price.marketPrice) : null;
                const before = old?.marketPrice !== null && old?.marketPrice !== undefined && Number.isFinite(Number(old.marketPrice)) ? Number(old.marketPrice) : null;
                const changePct = current !== null && before !== null && before > 0
                  ? Math.round(((current - before) / before) * 10000) / 100 : null;
                sealedProducts.push({
                  id: Number(product.productId), game: category.game, gameLabel: category.label,
                  set: group.name, setId: Number(group.groupId), releaseDate: group.publishedOn ?? "",
                  name: productName, image: product.imageUrl ?? "", url: product.url ?? "", variant,
                  marketPrice: current,
                  lowPrice: price?.lowPrice !== null && price?.lowPrice !== undefined && Number.isFinite(Number(price.lowPrice)) ? Number(price.lowPrice) : null,
                  previousPrice: before, changePct, previousAt: old?.observedAt ?? previous?.generatedAt ?? null, observedAt: generatedAt
                });
              }
            }
            continue;
          }
          const priceRows = byProduct.get(Number(product.productId)) ?? [];
          if (!priceRows.length) {
            products.push({
              id: Number(product.productId), game: category.game, gameLabel: category.label,
              set: group.name, setId: Number(group.groupId), releaseDate: group.publishedOn ?? "",
              name: product.name ?? "Unknown card", number, rarity, image: product.imageUrl ?? "",
              url: product.url ?? "", variant: "Normal", marketPrice: null, lowPrice: null,
              previousPrice: null, changePct: null, previousAt: null
            });
          }
          for (const price of priceRows) {
            const variant = price.subTypeName || "Normal";
            const key = makeKey(product.productId, variant);
            const old = prior.get(key);
            const current = price.marketPrice !== null && price.marketPrice !== undefined && Number.isFinite(Number(price.marketPrice)) ? Number(price.marketPrice) : null;
            const before = old && old.marketPrice !== null && old.marketPrice !== undefined && Number.isFinite(Number(old.marketPrice)) ? Number(old.marketPrice) : null;
            const changePct = current !== null && before !== null && before > 0
              ? Math.round(((current - before) / before) * 10000) / 100 : null;
            products.push({
              id: Number(product.productId), game: category.game, gameLabel: category.label,
              set: group.name, setId: Number(group.groupId), releaseDate: group.publishedOn ?? "",
              name: product.name ?? "Unknown card", number, rarity, image: product.imageUrl ?? "",
              url: product.url ?? "", variant, marketPrice: current,
              lowPrice: price.lowPrice !== null && price.lowPrice !== undefined && Number.isFinite(Number(price.lowPrice)) ? Number(price.lowPrice) : null,
              previousPrice: before, changePct, previousAt: old?.observedAt ?? previous?.generatedAt ?? null, observedAt: generatedAt
            });
          }
        }
      } catch (error) {
        failures.push(`${category.label} / ${group.name}: ${error.message}`);
      }
    }
  }
  if (products.length === 0) throw new Error("No catalog products were fetched; the existing data file was left untouched.");
  latestSets.sort((a, b) => String(b.releaseDate).localeCompare(String(a.releaseDate)));
  const moves = products.filter((item) => item.changePct !== null && Math.abs(item.changePct) >= PRICE_MOVE_THRESHOLD)
    .sort((a, b) => Math.abs(b.changePct) - Math.abs(a.changePct));
  if (failures.length > Math.max(12, Math.ceil(latestSets.length * 0.12))) {
    throw new Error(`Too many failed group syncs (${failures.length}); previous market data was left untouched.`);
  }
  const output = {
    sealedCatalogVersion: 4, generatedAt, source: "TCGCSV / TCGplayer daily catalog and market-price export",
    sourceUpdatedAt, sourceCadence: "Daily; source build is normally around 20:00 UTC",
    priceThresholdPct: PRICE_MOVE_THRESHOLD, games: CATEGORIES.map(({ game, label }) => ({ game, label })),
    latestSets, products, sealedProducts, priceMoves: moves, sales: { available: false, reason: "No verified daily sales-quantity feed is connected." },
    sync: { warnings: failures.slice(0, 40), warningCount: failures.length },
    previousSnapshotAt: previous?.generatedAt ?? null
  };
  const temporary = `${OUTPUT}.tmp`;
  await fs.writeFile(temporary, JSON.stringify(output));
  await fs.rename(temporary, OUTPUT);
  console.log(JSON.stringify({
    generatedAt, sourceUpdatedAt, products: products.length, sealedProducts: sealedProducts.length, sets: latestSets.length,
    priceMoves: moves.length, warnings: failures.length, previousSnapshotAt: output.previousSnapshotAt
  }, null, 2));
}
main().catch((error) => { console.error(error); process.exitCode = 1; });


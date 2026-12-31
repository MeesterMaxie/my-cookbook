// Turns American measures into grams, millilitres and °C. Plain arithmetic, so it costs no AI credit.

const FRACTIONS = { '½': 1 / 2, '¼': 1 / 4, '¾': 3 / 4, '⅓': 1 / 3, '⅔': 2 / 3, '⅛': 1 / 8, '⅜': 3 / 8, '⅝': 5 / 8, '⅞': 7 / 8 }
// Also "1 and 3/4" and "1-1/2".
const NUMBER = '(?:\\d+(?:\\s+|\\s*(?:and|en|&|-)\\s*)(?:\\d+/\\d+|[½¼¾⅓⅔⅛⅜⅝⅞])|\\d+/\\d+|\\d+(?:[.,]\\d+)?\\s*[½¼¾⅓⅔⅛⅜⅝⅞]|[½¼¾⅓⅔⅛⅜⅝⅞]|\\d+(?:[.,]\\d+)?)'
const UNIT = 'fl(?:uid)?\\.?\\s*(?:oz|ounces?)|cups?|ounces?|oz|pounds?|lbs?|sticks?|pints?|quarts?'
const METRIC = '(?:\\d+(?:[.,]\\d+)?\\s*(?:-|–|to)\\s*)?\\d+(?:[.,]\\d+)?\\s*(?:kg|g|grams?|ml|millilit(?:er|re)s?|l|lit(?:er|re)s?)\\b'

// Grams in one American cup; 0 means a liquid, which is measured in millilitres. The first match counts.
const CUP = [
  [170, 'chocolate|choc chips'], [85, 'cocoa|cacao'], [245, 'pumpkin (?:puree|purée)|applesauce|yogh?urt'], [0, 'ice cream'],
  [230, 'cream cheese|sour cream|cr[eè]me fra[iî]che|mascarpone|ricotta|cottage cheese'], [250, 'peanut butter|almond butter|nut butter|tahini'],
  [120, 'milk powder|powdered milk|powdered sugar|confectioners|icing sugar|poedersuiker'], [100, 'almond flour|almond meal|graham'], [120, 'corn ?starch|corn ?flour|maizena'],
  [340, 'honey|honing|molasses'], [220, 'mayo|mayonnaise|ketchup|pesto'], [300, 'jam|marmalade'],
  [0, 'broth|stock|bouillon|juice|vinegar|syrup|sauce|extract|coffee|espresso|passata|half-and-half|condensed milk'], [140, 'squash'],
  [0, 'water|milk|buttermilk|melk|cream|room(?! temp)|wine|wijn|beer|oil|olie|lemonade|soda|rum|liqueur'],
  [227, 'butter|boter|margarine|ghee|lard|shortening'], [125, 'flour|bloem|meel'], [200, 'sugar|suiker'],
  [270, 'salt|zout'], [50, 'panko|marshmallows?'], [110, 'bread ?crumbs?|paneermeel'], [90, 'parmesan|parmigiano|pecorino|parmezaan'], [150, 'feta'], [110, 'cheese|cheddar|mozzarella|gruy[eè]re|gouda|kaas'],
  [90, 'oats|oatmeal|havermout'], [120, 'granola|muesli'], [160, 'polenta|cornmeal|semolina'], [175, 'couscous|quinoa|bulgur'], [150, 'cooked rice'], [190, 'rice|rijst|lentils?|linzen'], [100, 'pasta|macaroni|penne|noodles?'],
  [85, 'coconut|kokos'], [120, 'walnuts?|pecans?|nuts?|noten'], [140, 'almonds?|cashews?|peanuts?|hazelnuts?|pistachios?|seeds?'], [150, 'raisins?|cranberries|sultanas?|dates?'],
  [30, 'spinach|spinazie|kale|arugula|rocket|lettuce|basil|parsley|cilantro|coriander|mint|dill|herbs'], [90, 'mushrooms?|broccoli|cabbage|cauliflower'],
  [180, 'beans?|chickpeas?'], [145, 'peas|corn|edamame'], [100, 'celery|scallions?|green onions?|leeks?'], [130, 'carrots?'], [150, 'onions?|peppers?|potato(?:es)?|tomato(?:es)?|zucchini|cucumbers?|blueberries|raspberries|strawberries|blackberries|berries|cherries|grapes|pineapple|mango|olives'],
  [225, 'bananas?'], [120, 'apples?'], [140, 'chicken|ham|turkey|beef|pork'],
].map(([grams, words]) => [grams, new RegExp(`(?<![\\p{L}])(?:${words})(?![\\p{L}])`, 'iu')])

function toNumber(text) {
  let total = 0
  for (const [part] of text.replace(',', '.').matchAll(/\d+\/\d+|\d+(?:\.\d+)?|[½¼¾⅓⅔⅛⅜⅝⅞]/g)) {
    const [a, b] = part.split('/')
    total += FRACTIONS[part] ?? (b ? a / b : +a)
  }
  return total
}

// Finds what is measured: first the words right after the amount, then the rest, then the words before it.
function gramsPerCup(after, before) {
  for (const text of [after.split(/[,;:(.]|\s(?:and|en)\s/)[0], after.slice(0, 80), before.slice(-40)]) {
    const found = CUP.find(([, words]) => words.test(text))
    if (found) return found[0]
  }
  return 0
}

const round = n => { const step = n < 25 ? 1 : n < 250 ? 5 : 10; return Math.max(1, Math.round(n / step) * step) }
function amount([low, high], unit) {
  const big = (high ?? low) >= 1000
  const show = n => String(big ? +(round(n) / 1000).toFixed(2) : round(n))
  return `${show(low)}${high ? `-${show(high)}` : ''} ${big ? { g: 'kg', ml: 'l' }[unit] : unit}`
}

const AMERICAN = new RegExp(`(?<![\\d/.,])(${NUMBER})(?:\\s*(?:-|–|to|or)\\s*(${NUMBER}))?(?:\\s*-\\s*|\\s*)(?:(?:heaping|heaped|packed|scant|level|generous|large)\\s+)?(${UNIT})(?![\\p{L}\\d])\\.?(\\s+of\\b(?!\\s+(?:the|this|that|your)\\b))?(?:\\s*\\(([^)]*)\\)|\\s*/\\s*(${METRIC}))?`, 'giu')
const DOUBLE = new RegExp(`(${METRIC})\\s*(?:\\(\\s*(?:about\\s+)?${NUMBER}\\s*(?:${UNIT})\\.?\\s*\\)|/\\s*${NUMBER}\\s*(?:${UNIT})(?![\\p{L}]))`, 'giu')

const INCHES = new RegExp(`(\\d\\s*[cm]m\\s*)\\(\\s*(?:${NUMBER}\\s*(?:-|–|to)\\s*)?${NUMBER}[\\s-]*inch(?:es)?\\s*\\)|(?<![\\d/.,])((?:${NUMBER}\\s*(?:x|×|by|-|–|to)\\s*)*${NUMBER})[\\s-]*inch(?:es)?\\b(?:\\s*\\(\\s*(\\d[^)]*[cm]m)\\s*\\))?`, 'giu')
const centimetres = text => { const cm = toNumber(text) * 2.54; return cm < 5 ? Math.round(cm * 2) / 2 : Math.round(cm) }

export function toMetric(text) {
  return text.replaceAll('⁄', '/')
    // Where the source gives both, its own metric amount is the right one.
    .replace(DOUBLE, '$1')
    .replace(AMERICAN, (all, a, b, unit, of, note, given, at, whole) => {
      const own = given ?? note?.match(new RegExp(METRIC, 'iu'))?.[0]
      if (own) return own
      const numbers = [toNumber(a), ...b ? [toNumber(b)] : []]
      const after = whole.slice(at + all.length), before = whole.slice(0, at)
      const rest = note ? ` (${note})` : ''
      const u = unit.toLowerCase()
      const times = n => numbers.map(x => x * n)
      if (/^fl/.test(u)) return amount(times(30), 'ml') + rest
      if (/^(oz|ounce)/.test(u)) return (/^\s*(ramekins?|glass|glasses|jars?|cups?|mugs?|bowls?)\b/i.test(after) ? amount(times(30), 'ml') : amount(times(28.35), 'g')) + rest
      if (/^(lb|pound)/.test(u)) return amount(times(453.6), 'g') + rest
      if (/^stick/.test(u)) return /butter|margarine/i.test(whole) ? amount(times(113), 'g') + rest : all
      const cups = /^pint/.test(u) ? 2 : /^quart/.test(u) ? 4 : 1
      const grams = gramsPerCup(after, before)
      return amount(times(cups * (grams || 240)), grams ? 'g' : 'ml') + rest
    })
    .replace(INCHES, (_, metric, sizes, own) => metric ? metric.trim() : own ?? sizes.split(/\s*(?:x|×|by|-|–|to)\s*/i).map(centimetres).join(/x|×|by/i.test(sizes) ? 'x' : '-') + ' cm')
    .replace(/(\d+)\s*°?\s*C\s*(?:\(|\/)\s*\d{3}\s*°?\s*F\)?/g, '$1°C')
    .replace(/(\d{3})\s*(?:°|º|degrees?)?\s*F(?:ahrenheit)?\b(?:\s*(?:\(|\/)\s*(\d+)\s*(?:°|º)?\s*C\)?)?/g, (_, f, c) => {
      const celsius = (f - 32) * 5 / 9
      // Oven dials go in tens, but the safe inside temperature of meat must stay exact.
      return `${c ?? (f < 250 ? Math.round(celsius) : Math.round(celsius / 10) * 10)}°C`
    })
}

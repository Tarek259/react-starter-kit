// Egyptian Arabic and Arabizi vocabulary from the local Python reference.
export const COLORS = {
  "ابيض": "أبيض",
  "اسود": "أسود",
  "احمر": "أحمر",
  "اخضر": "أخضر",
  "ازرق": "أزرق",
  "كحلي": "كحلي",
  "بيج": "بيج",
  "رمادي": "رمادي",
  "اصفر": "أصفر",
  "وردي": "وردي",
  "بني": "بني",
  "موف": "موف",
  "abyad": "أبيض",
  "aswed": "أسود",
  "eswed": "أسود",
  "aswad": "أسود",
  "ahmar": "أحمر",
  "akhdar": "أخضر",
  "azraq": "أزرق",
  "kohli": "كحلي",
  "kuhli": "كحلي",
  "beige": "بيج",
  "romadi": "رمادي",
  "asfar": "أصفر",
  "wardy": "وردي",
  "bony": "بني"
} as Record<string, string>;
export const ITEMS = {
  "قميص": "قميص",
  "بنطلون": "بنطلون",
  "فستان": "فستان",
  "جاكيت": "جاكيت",
  "جاكت": "جاكيت",
  "تيشيرت": "تيشيرت",
  "شوز": "شوز",
  "حذاء": "حذاء",
  "شنطه": "شنطة",
  "جيبه": "جيبة",
  "تنوره": "جيبة",
  "بدله": "بدلة",
  "tshirt": "تيشيرت",
  "pantalon": "بنطلون",
  "dress": "فستان",
  "jacket": "جاكيت",
  "shoes": "شوز",
  "bag": "شنطة"
} as Record<string, string>;
export const CITIES = {
  "القاهره": "Cairo",
  "الجيزه": "Giza",
  "اسكندريه": "Alexandria",
  "الاسكندريه": "Alexandria",
  "المنصوره": "Mansoura",
  "طنطا": "Tanta",
  "اسيوط": "Assiut",
  "cairo": "Cairo",
  "giza": "Giza",
  "alex": "Alexandria"
} as Record<string, string>;
export const NEGATIONS = new Set(["belash", "mesh", "mish", "بلاش", "لا", "مش", "منغير"]);
export const SIZES = {
  "s": "S",
  "m": "M",
  "l": "L",
  "xl": "XL",
  "xxl": "XXL",
  "2xl": "XXL"
} as Record<string, string>;
export const CURRENCY = new Set(["egp", "geneh", "le", "ج", "جنيه"]);
export const APPROX = new Set(["about", "around", "تقريبا", "حوالي", "نحو"]);
export const INTENTS = [  ["handoff", new Set(["agent", "human", "انسان", "بشري", "كلمني", "موظف", "موظفين"])],
  ["buy", new Set(["checkout", "اشتري", "ضيف", "ضيفه", "للسله", "هاخد", "هاخده"])],
  ["price_question", new Set(["price", "بكام", "بكم", "سعر", "كام"])],
  ["compare", new Set(["compare", "الفرق", "قارن", "مقارنه"])],
  ["search", new Set(["3ayez", "awez", "ayez", "looking", "want", "ادور", "بدور", "عاوز", "عايز"])]
] as const;

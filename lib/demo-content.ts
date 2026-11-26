// Demo content for "Café Atlas" (step 17a): a generic, original Moroccan-cafe menu. No real brand,
// person or business names. Base names are French (the default locale); translations en/fr/ar.
// Quantities are per portion in the ingredient's DISPLAY unit (g/ml/pc, or kg/l for bulk goods,
// converted by the seed). Prices in centimes. Plain data, no logic.
import type { DisplayUnit } from "@/lib/inventory-units";

export type Tr = { en: string; fr: string; ar: string };

// price: centimes per DISPLAY unit (per kg, per l, per piece, per g...). threshold in display unit.
export type DemoIngredient = { key: string; name: Tr; unit: DisplayUnit; price: number; threshold: string };

export const INGREDIENTS: DemoIngredient[] = [
  { key: "chicken", name: { fr: "Poulet", en: "Chicken", ar: "دجاج" }, unit: "KG", price: 4500, threshold: "3" },
  { key: "lamb", name: { fr: "Agneau", en: "Lamb", ar: "لحم الغنم" }, unit: "KG", price: 12000, threshold: "2" },
  { key: "beef", name: { fr: "Bœuf haché", en: "Minced beef", ar: "لحم بقري مفروم" }, unit: "KG", price: 9500, threshold: "2" },
  { key: "eggs", name: { fr: "Œufs", en: "Eggs", ar: "بيض" }, unit: "PC", price: 150, threshold: "30" },
  { key: "tomato", name: { fr: "Tomates", en: "Tomatoes", ar: "طماطم" }, unit: "KG", price: 800, threshold: "4" },
  { key: "onion", name: { fr: "Oignons", en: "Onions", ar: "بصل" }, unit: "KG", price: 600, threshold: "3" },
  { key: "carrot", name: { fr: "Carottes", en: "Carrots", ar: "جزر" }, unit: "KG", price: 600, threshold: "2" },
  { key: "potato", name: { fr: "Pommes de terre", en: "Potatoes", ar: "بطاطس" }, unit: "KG", price: 700, threshold: "3" },
  { key: "zucchini", name: { fr: "Courgettes", en: "Zucchini", ar: "كوسة" }, unit: "KG", price: 800, threshold: "2" },
  { key: "eggplant", name: { fr: "Aubergines", en: "Eggplant", ar: "باذنجان" }, unit: "KG", price: 900, threshold: "2" },
  { key: "pepper", name: { fr: "Poivrons", en: "Peppers", ar: "فلفل حلو" }, unit: "KG", price: 1200, threshold: "1" },
  { key: "lentils", name: { fr: "Lentilles", en: "Lentils", ar: "عدس" }, unit: "KG", price: 1800, threshold: "1" },
  { key: "chickpeas", name: { fr: "Pois chiches", en: "Chickpeas", ar: "حمص" }, unit: "KG", price: 2000, threshold: "1" },
  { key: "semolina", name: { fr: "Semoule", en: "Couscous semolina", ar: "سميد الكسكس" }, unit: "KG", price: 1400, threshold: "3" },
  { key: "spaghetti", name: { fr: "Spaghetti", en: "Spaghetti", ar: "سباغيتي" }, unit: "KG", price: 1800, threshold: "1" },
  { key: "bucatini", name: { fr: "Bucatini", en: "Bucatini", ar: "بوكاتيني" }, unit: "KG", price: 2800, threshold: "1" },
  { key: "linguine", name: { fr: "Linguine", en: "Linguine", ar: "لينغويني" }, unit: "KG", price: 2400, threshold: "1" },
  { key: "oil", name: { fr: "Huile d'olive", en: "Olive oil", ar: "زيت الزيتون" }, unit: "L", price: 7500, threshold: "2" },
  { key: "cheese", name: { fr: "Fromage frais", en: "Fresh cheese", ar: "جبن طري" }, unit: "KG", price: 9000, threshold: "1" },
  { key: "pastry", name: { fr: "Feuilles de brick", en: "Brick pastry sheets", ar: "أوراق البسطيلة" }, unit: "PC", price: 100, threshold: "40" },
  { key: "milk", name: { fr: "Lait", en: "Milk", ar: "حليب" }, unit: "L", price: 800, threshold: "4" },
  { key: "almonds", name: { fr: "Amandes", en: "Almonds", ar: "لوز" }, unit: "KG", price: 12000, threshold: "1" },
  { key: "prunes", name: { fr: "Pruneaux", en: "Prunes", ar: "برقوق مجفف" }, unit: "KG", price: 6000, threshold: "1" },
  { key: "olives", name: { fr: "Olives", en: "Olives", ar: "زيتون" }, unit: "KG", price: 4000, threshold: "1" },
  { key: "lemon", name: { fr: "Citron confit", en: "Preserved lemon", ar: "حامض مصبر" }, unit: "KG", price: 3500, threshold: "1" },
  { key: "spices", name: { fr: "Épices", en: "Spices", ar: "توابل" }, unit: "G", price: 15, threshold: "300" },
  { key: "herbs", name: { fr: "Herbes fraîches", en: "Fresh herbs", ar: "أعشاب طازجة" }, unit: "G", price: 4, threshold: "300" },
  { key: "mint", name: { fr: "Menthe", en: "Mint", ar: "نعناع" }, unit: "G", price: 3, threshold: "500" },
  { key: "tea", name: { fr: "Thé vert", en: "Green tea", ar: "شاي أخضر" }, unit: "G", price: 12, threshold: "300" },
  { key: "coffee", name: { fr: "Café moulu", en: "Ground coffee", ar: "بن مطحون" }, unit: "KG", price: 18000, threshold: "1" },
  { key: "sugar", name: { fr: "Sucre", en: "Sugar", ar: "سكر" }, unit: "KG", price: 900, threshold: "3" },
  { key: "honey", name: { fr: "Miel", en: "Honey", ar: "عسل" }, unit: "KG", price: 12000, threshold: "1" },
  { key: "butter", name: { fr: "Beurre", en: "Butter", ar: "زبدة" }, unit: "KG", price: 9000, threshold: "1" },
  { key: "flour", name: { fr: "Farine", en: "Flour", ar: "دقيق" }, unit: "KG", price: 600, threshold: "3" },
  { key: "orange", name: { fr: "Oranges", en: "Oranges", ar: "برتقال" }, unit: "PC", price: 120, threshold: "40" },
  { key: "avocado", name: { fr: "Avocats", en: "Avocados", ar: "أفوكادو" }, unit: "PC", price: 400, threshold: "10" },
];

// Recipe line: ingredient key and quantity per portion in the ingredient's DISPLAY unit.
export type RecipeLine = [string, string];
export type DemoChoice = { name: Tr; delta: number; recipe?: RecipeLine[] };
export type DemoGroup = { name: Tr; required: boolean; choices: DemoChoice[] };
export type DemoDish = {
  key: string;
  name: Tr;
  description: Tr;
  price: number;
  weight: number; // how often it is ordered (relative)
  recipe: RecipeLine[]; // empty = no recipe (cost unknown)
  recipeNotes?: string;
  groups?: DemoGroup[];
};
export type DemoCategory = { key: string; name: Tr; dishes: DemoDish[] };

const t = (fr: string, en: string, ar: string): Tr => ({ fr, en, ar });

export const MENU: DemoCategory[] = [
  {
    key: "starters", name: t("Entrées", "Starters", "المقبلات"), dishes: [
      { key: "harira", name: t("Harira", "Harira soup", "حريرة"), description: t("Soupe de tomates, lentilles et pois chiches", "Tomato, lentil and chickpea soup", "حساء الطماطم والعدس والحمص"), price: 2500, weight: 7,
        recipe: [["lentils", "0,03"], ["chickpeas", "0,03"], ["tomato", "0,08"], ["onion", "0,03"], ["herbs", "5"], ["flour", "0,01"], ["spices", "2"]],
        recipeNotes: "Mijoter 40 min. Ajouter la farine délayée à la fin." },
      { key: "zaalouk", name: t("Zaalouk", "Zaalouk", "زعلوك"), description: t("Caviar d'aubergines aux tomates et épices", "Smoky eggplant and tomato dip", "باذنجان مهروس بالطماطم والتوابل"), price: 3000, weight: 4,
        recipe: [["eggplant", "0,2"], ["tomato", "0,1"], ["oil", "0,015"], ["spices", "2"]] },
      { key: "taktouka", name: t("Taktouka", "Taktouka", "تكتوكة"), description: t("Poivrons grillés et tomates", "Roasted peppers and tomatoes", "فلفل مشوي وطماطم"), price: 3000, weight: 3,
        recipe: [["pepper", "0,15"], ["tomato", "0,1"], ["oil", "0,015"], ["spices", "2"]] },
      { key: "briouates", name: t("Briouates au fromage", "Cheese briouats", "بريوات بالجبن"), description: t("Feuilletés croustillants au fromage frais", "Crispy pastries with fresh cheese", "رقائق مقرمشة محشوة بالجبن"), price: 4000, weight: 4,
        recipe: [["pastry", "3"], ["cheese", "0,06"], ["oil", "0,02"], ["herbs", "3"]] },
    ],
  },
  {
    key: "tajines", name: t("Tajines", "Tajines", "الطواجن"), dishes: [
      { key: "tajine-chicken", name: t("Tajine de poulet au citron confit", "Chicken tajine with preserved lemon", "طاجين الدجاج بالحامض"), description: t("Poulet fermier, olives et citron confit", "Chicken, olives and preserved lemon", "دجاج وزيتون وحامض مصبر"), price: 8500, weight: 9,
        recipe: [["chicken", "0,25"], ["lemon", "0,03"], ["olives", "0,04"], ["onion", "0,08"], ["spices", "5"], ["oil", "0,02"]],
        recipeNotes: "Faire mariner la veille. Cuisson douce 1 h 15." },
      { key: "tajine-kefta", name: t("Tajine de kefta aux œufs", "Kefta tajine with eggs", "طاجين الكفتة بالبيض"), description: t("Boulettes épicées, sauce tomate, œufs", "Spiced meatballs, tomato sauce, eggs", "كرات لحم متبلة بصلصة الطماطم والبيض"), price: 7500, weight: 7,
        recipe: [["beef", "0,2"], ["eggs", "2"], ["tomato", "0,15"], ["spices", "5"], ["herbs", "5"]],
        groups: [{ name: t("Accompagnement", "Side", "المرافق"), required: false, choices: [
          { name: t("Pain", "Bread", "خبز"), delta: 0, recipe: [["flour", "0,08"]] },
          { name: t("Frites", "Fries", "بطاطس مقلية"), delta: 1000, recipe: [["potato", "0,15"], ["oil", "0,02"]] },
        ] }] },
      { key: "tajine-lamb", name: t("Tajine d'agneau aux pruneaux", "Lamb tajine with prunes", "طاجين اللحم بالبرقوق"), description: t("Agneau fondant, pruneaux et amandes", "Tender lamb, prunes and almonds", "لحم غنم طري وبرقوق ولوز"), price: 11000, weight: 6,
        recipe: [["lamb", "0,25"], ["prunes", "0,06"], ["almonds", "0,02"], ["onion", "0,08"], ["spices", "5"], ["honey", "0,01"]],
        recipeNotes: "Pruneaux trempés 30 min. Amandes grillées au dernier moment." },
      { key: "tajine-veg", name: t("Tajine de légumes", "Vegetable tajine", "طاجين الخضر"), description: t("Légumes de saison mijotés", "Slow-cooked seasonal vegetables", "خضر موسمية مطهوة على نار هادئة"), price: 6500, weight: 4,
        recipe: [["carrot", "0,1"], ["potato", "0,15"], ["zucchini", "0,1"], ["tomato", "0,08"], ["oil", "0,02"], ["spices", "3"]] },
    ],
  },
  {
    key: "couscous", name: t("Couscous", "Couscous", "الكسكس"), dishes: [
      { key: "couscous-veg", name: t("Couscous aux sept légumes", "Seven-vegetable couscous", "كسكس بسبع خضار"), description: t("Semoule fine et légumes du marché", "Fine semolina with market vegetables", "سميد رقيق مع خضر السوق"), price: 8000, weight: 5,
        recipe: [["semolina", "0,15"], ["carrot", "0,08"], ["zucchini", "0,08"], ["chickpeas", "0,03"], ["onion", "0,05"], ["spices", "3"], ["butter", "0,01"]] },
      { key: "couscous-chicken", name: t("Couscous au poulet", "Chicken couscous", "كسكس بالدجاج"), description: t("Poulet, légumes et bouillon parfumé", "Chicken, vegetables and fragrant broth", "دجاج وخضر ومرق معطر"), price: 9000, weight: 6,
        recipe: [["semolina", "0,15"], ["chicken", "0,2"], ["carrot", "0,08"], ["zucchini", "0,06"], ["spices", "3"], ["butter", "0,01"]] },
      { key: "couscous-tfaya", name: t("Couscous tfaya", "Couscous with caramelised onions", "كسكس بالتفاية"), description: t("Agneau, oignons caramélisés et amandes", "Lamb, caramelised onions and almonds", "لحم غنم وبصل مكرمل ولوز"), price: 10500, weight: 4,
        recipe: [["semolina", "0,15"], ["lamb", "0,2"], ["onion", "0,12"], ["almonds", "0,02"], ["honey", "0,01"], ["spices", "4"]],
        recipeNotes: "Tfaya : oignons cuits 45 min avec miel et cannelle." },
    ],
  },
  {
    key: "pasta", name: t("Pâtes", "Pasta", "المعكرونة"), dishes: [
      { key: "bolognese", name: t("Bolognese", "Bolognese", "بولونيز"), description: t("Sauce tomate mijotée au bœuf haché", "Slow-cooked tomato and minced beef sauce", "صلصة طماطم مطهوة مع لحم مفروم"), price: 7000, weight: 8,
        recipe: [["beef", "0,12"], ["tomato", "0,15"], ["onion", "0,04"], ["oil", "0,01"], ["herbs", "3"]],
        recipeNotes: "Sauce préparée le matin, réchauffée à la commande.",
        groups: [{ name: t("Type de pâtes", "Pasta type", "نوع المعكرونة"), required: true, choices: [
          { name: t("Bucatini", "Bucatini", "بوكاتيني"), delta: 500, recipe: [["bucatini", "0,12"]] },
          { name: t("Spaghetti", "Spaghetti", "سباغيتي"), delta: 0, recipe: [["spaghetti", "0,12"]] },
          { name: t("Linguine", "Linguine", "لينغويني"), delta: 0, recipe: [["linguine", "0,12"]] },
        ] }] },
      { key: "pesto", name: t("Pâtes au pesto d'herbes", "Herb pesto pasta", "معكرونة بصلصة الأعشاب"), description: t("Spaghetti, herbes fraîches et fromage", "Spaghetti, fresh herbs and cheese", "سباغيتي بالأعشاب الطازجة والجبن"), price: 6500, weight: 4,
        recipe: [["spaghetti", "0,12"], ["herbs", "20"], ["oil", "0,02"], ["cheese", "0,02"], ["almonds", "0,01"]] },
      { key: "pomodoro", name: t("Pâtes tomate et basilic", "Tomato and basil pasta", "معكرونة بالطماطم والريحان"), description: t("Sauce tomate fraîche", "Fresh tomato sauce", "صلصة طماطم طازجة"), price: 5500, weight: 3,
        recipe: [["spaghetti", "0,12"], ["tomato", "0,15"], ["herbs", "5"], ["oil", "0,015"]] },
    ],
  },
  {
    key: "desserts", name: t("Desserts", "Desserts", "الحلويات"), dishes: [
      { key: "pastilla-milk", name: t("Pastilla au lait", "Milk pastilla", "بسطيلة بالحليب"), description: t("Feuilles croustillantes, crème au lait et amandes", "Crisp pastry, milk cream and almonds", "رقائق مقرمشة بكريمة الحليب واللوز"), price: 4000, weight: 4,
        recipe: [["pastry", "2"], ["milk", "0,15"], ["almonds", "0,02"], ["sugar", "0,02"]] },
      { key: "msemen", name: t("Msemen au miel", "Msemen with honey", "مسمن بالعسل"), description: t("Crêpe feuilletée, miel et beurre", "Flaky pancake, honey and butter", "مسمن مورق بالعسل والزبدة"), price: 3000, weight: 5,
        recipe: [["flour", "0,08"], ["honey", "0,02"], ["butter", "0,01"]] },
      { key: "orange-salad", name: t("Salade d'oranges à la cannelle", "Orange salad with cinnamon", "سلطة البرتقال بالقرفة"), description: t("Oranges fraîches, cannelle et eau de fleur", "Fresh oranges and cinnamon", "برتقال طازج بالقرفة"), price: 3000, weight: 3,
        recipe: [["orange", "2"], ["sugar", "0,01"], ["spices", "2"]] },
      { key: "gazelle", name: t("Cornes de gazelle (3)", "Gazelle horns (3)", "كعب الغزال (3)"), description: t("Pâte d'amande parfumée", "Fragrant almond paste pastries", "حلوى عجينة اللوز المعطرة"), price: 3500, weight: 3,
        recipe: [["almonds", "0,04"], ["flour", "0,03"], ["sugar", "0,02"], ["butter", "0,01"]] },
    ],
  },
  {
    key: "drinks", name: t("Boissons", "Drinks", "المشروبات"), dishes: [
      { key: "mint-tea", name: t("Thé à la menthe", "Mint tea", "أتاي بالنعناع"), description: t("Thé vert, menthe fraîche", "Green tea with fresh mint", "شاي أخضر بالنعناع الطازج"), price: 1500, weight: 14,
        recipe: [["mint", "10"], ["tea", "5"], ["sugar", "0,015"]],
        groups: [{ name: t("Format", "Size", "الحجم"), required: false, choices: [
          { name: t("Théière", "Teapot", "براد"), delta: 1000, recipe: [["mint", "10"], ["tea", "5"], ["sugar", "0,015"]] },
        ] }] },
      { key: "coffee", name: t("Café noir", "Black coffee", "قهوة سوداء"), description: t("Expresso serré", "Short espresso", "إسبريسو"), price: 1500, weight: 10,
        recipe: [["coffee", "0,018"]],
        groups: [{ name: t("Lait", "Milk", "الحليب"), required: false, choices: [
          { name: t("Nuage de lait", "Dash of milk", "قليل من الحليب"), delta: 300, recipe: [["milk", "0,05"]] },
        ] }] },
      { key: "orange-juice", name: t("Jus d'orange pressé", "Fresh orange juice", "عصير برتقال طازج"), description: t("Pressé à la commande", "Squeezed to order", "يعصر عند الطلب"), price: 2500, weight: 6,
        recipe: [["orange", "4"]] },
      { key: "avocado", name: t("Jus d'avocat", "Avocado smoothie", "عصير الأفوكادو"), description: t("Avocat, lait et sucre", "Avocado, milk and sugar", "أفوكادو وحليب وسكر"), price: 3000, weight: 3,
        recipe: [["avocado", "1"], ["milk", "0,2"], ["sugar", "0,015"]] },
      // Bottled drinks: no recipe on purpose (their orders count as "cost unknown" in the stats).
      { key: "water", name: t("Eau minérale 50 cl", "Mineral water 50 cl", "ماء معدني 50 سل"), description: t("Bouteille", "Bottle", "قنينة"), price: 1000, weight: 1.6, recipe: [] },
      { key: "soda", name: t("Soda", "Soft drink", "مشروب غازي"), description: t("Canette", "Can", "علبة"), price: 1500, weight: 1.6, recipe: [] },
    ],
  },
];

export const NOTES = [
  "Sans sel", "Peu épicé", "Sans oignon", "Bien cuit", "Sauce à part", "Sans sucre", "Bien chaud", "Sans coriandre",
];

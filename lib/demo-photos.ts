// Café Atlas demo photos (owner, Dec 8): 16 dishes, the rest keep the tinted tile (which also shows
// the fallback). Every photo is from Pexels (free to use on a public website, no credit required);
// LICENSES.txt records each one anyway. scripts/demo-photos.ts turns the originals into
// public/demo/dishes/<key>.webp (1200 px) and <key>-400.webp the same way the owner editor does;
// lib/demo-seed.ts sets the photo columns from this list; lib/demo-check.ts checks the files.
//
// `focus`: where the square crop is centred, as fractions of the width and height (default: the
// centre). Only set where the centred square cut the dish badly.

export type DemoPhoto = {
  pexelsId: number;
  photographer: string;
  page: string; // the photo's page on pexels.com
  focus?: { x: number; y: number };
  note?: string; // a close equivalent rather than the dish itself
};

export const DEMO_PHOTO_SIDE = 1200;
export const DEMO_THUMB_SIDE = 400;

export const DEMO_PHOTOS: Record<string, DemoPhoto> = {
  harira: { pexelsId: 15108369, photographer: "Shameel mukkath", page: "https://www.pexels.com/photo/a-bowl-of-soup-with-carrots-celery-and-lemon-15108369/" },
  briouates: { pexelsId: 9027521, photographer: "I Own My Food Art", page: "https://www.pexels.com/photo/crunchy-samosa-over-a-ceramic-plate-9027521/", note: "samosas, close to briouats" },
  "tajine-chicken": { pexelsId: 2287524, photographer: "Zak Chapman", page: "https://www.pexels.com/photo/yellow-corn-2287524/" },
  "tajine-kefta": { pexelsId: 5175606, photographer: "Shameel mukkath", page: "https://www.pexels.com/photo/cooked-meat-with-red-sauce-on-white-ceramic-plate-5175606/", note: "meatballs in tomato sauce, without the eggs" },
  "tajine-lamb": { pexelsId: 30068445, photographer: "Moussa Idrissi", page: "https://www.pexels.com/photo/traditional-moroccan-lamb-tagine-with-prunes-30068445/" },
  "tajine-veg": { pexelsId: 36984667, photographer: "abdellatif jellab", page: "https://www.pexels.com/photo/traditional-moroccan-vegetable-tagine-36984667/" },
  "couscous-veg": { pexelsId: 1618929, photographer: "Zak Chapman", page: "https://www.pexels.com/photo/cooked-dish-1618929/" },
  bolognese: { pexelsId: 30268860, photographer: "Vano Pereira", page: "https://www.pexels.com/photo/delicious-plate-of-spaghetti-bolognese-on-wooden-table-30268860/" },
  pesto: { pexelsId: 38731672, photographer: "Anya Dunes", page: "https://www.pexels.com/photo/delicious-rigatoni-pasta-with-pesto-sauce-38731672/", note: "rigatoni rather than linguine" },
  pomodoro: { pexelsId: 36753771, photographer: "Lidya Kohen", page: "https://www.pexels.com/photo/delicious-spaghetti-pasta-with-fresh-tomatoes-36753771/", focus: { x: 0.5, y: 0.62 } },
  "orange-salad": { pexelsId: 38173034, photographer: "mizuho", page: "https://www.pexels.com/photo/colorful-vegetables-and-fruits-on-plates-38173034/", focus: { x: 0.5, y: 0.4 }, note: "carrot and orange salad" },
  msemen: { pexelsId: 29473854, photographer: "ABDELLAH ZIKI", page: "https://www.pexels.com/photo/delicious-flatbread-with-cream-spread-on-wooden-table-29473854/" },
  gazelle: { pexelsId: 30068449, photographer: "Moussa Idrissi", page: "https://www.pexels.com/photo/traditional-moroccan-almond-cookies-on-wooden-board-30068449/", note: "almond ghriba rather than gazelle horns" },
  "mint-tea": { pexelsId: 30906050, photographer: "Moussa Idrissi", page: "https://www.pexels.com/photo/traditional-moroccan-mint-tea-with-artisan-cups-30906050/" },
  coffee: { pexelsId: 19873648, photographer: "Arda Kaykısız", page: "https://www.pexels.com/photo/cup-of-coffee-on-tray-on-table-19873648/" },
  "orange-juice": { pexelsId: 4958856, photographer: "ROMAN ODINTSOV", page: "https://www.pexels.com/photo/orange-fruits-on-the-table-4958856/" },
};

export const demoPhotoUrls = (key: string) => ({
  imageUrl: `/demo/dishes/${key}.webp`,
  thumbUrl: `/demo/dishes/${key}-400.webp`,
});

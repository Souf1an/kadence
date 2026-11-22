import "dotenv/config";
import { prisma } from "../lib/prisma";

const SLUG = "chez-fatima";

const CATEGORIES: Record<string, Record<string, string>> = {
  Tajines: { fr: "Tajines", ar: "الطواجن" },
};

const ITEMS: Record<
  string,
  {
    description: string;
    translations: Record<string, { name: string; description: string }>;
  }
> = {
  "Chicken Tajine": {
    description: "Slow-cooked with preserved lemon and olives.",
    translations: {
      fr: { name: "Tajine de poulet", description: "Mijoté lentement au citron confit et aux olives." },
      ar: { name: "طاجين الدجاج", description: "مطهو ببطء مع الليمون المخلل والزيتون." },
    },
  },
  "Lamb Tajine": {
    description: "Tender lamb with prunes and almonds.",
    translations: {
      fr: { name: "Tajine d'agneau", description: "Agneau tendre aux pruneaux et aux amandes." },
      ar: { name: "طاجين لحم الضأن", description: "لحم ضأن طري مع البرقوق واللوز." },
    },
  },
};

async function main() {
  const restaurant = await prisma.restaurant.findUniqueOrThrow({ where: { slug: SLUG } });

  for (const [name, byLocale] of Object.entries(CATEGORIES)) {
    const category = await prisma.category.findUniqueOrThrow({
      where: { restaurantId_name: { restaurantId: restaurant.id, name } },
    });
    for (const [locale, translated] of Object.entries(byLocale)) {
      await prisma.categoryTranslation.upsert({
        where: { categoryId_locale: { categoryId: category.id, locale } },
        update: { name: translated },
        create: { categoryId: category.id, locale, name: translated },
      });
    }
  }

  for (const [name, data] of Object.entries(ITEMS)) {
    const item = await prisma.menuItem.findUniqueOrThrow({
      where: { restaurantId_name: { restaurantId: restaurant.id, name } },
    });
    await prisma.menuItem.update({
      where: { id: item.id },
      data: { description: data.description },
    });
    for (const [locale, translated] of Object.entries(data.translations)) {
      await prisma.menuItemTranslation.upsert({
        where: { menuItemId_locale: { menuItemId: item.id, locale } },
        update: translated,
        create: { menuItemId: item.id, locale, ...translated },
      });
    }
  }

  console.log("Translations seeded.");
}

main()
  .catch((e) => {
    console.error(e);
    process.exit(1);
  })
  .finally(() => prisma.$disconnect());
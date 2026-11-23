import { Suspense } from "react";
import Link from "next/link";
import { notFound, redirect } from "next/navigation";
import { getTranslations } from "next-intl/server";
import { prisma } from "@/lib/prisma";
import { getStaffContext } from "@/lib/staff";
import { getAppUrl } from "@/lib/app-url";
import { qrSvgPath, tableUrl } from "@/lib/qr";
import { PrintButton } from "../table-forms";

type Params = Promise<{ slug: string }>;

// Deliberately trilingual on every card, whatever the owner's UI language.
const SCAN_LINES = [
  { lang: "en", dir: "ltr", text: "Scan to order" },
  { lang: "fr", dir: "ltr", text: "Scannez pour commander" },
  { lang: "ar", dir: "rtl", text: "امسح الرمز للطلب" },
] as const;

export default async function PrintPage({ params }: { params: Params }) {
  const t = await getTranslations("Tables");
  return (
    <main className="mx-auto max-w-4xl p-6 print:max-w-none print:p-0">
      <Suspense fallback={<p className="text-gray-500">{t("loading")}</p>}>
        <Sheet params={params} />
      </Suspense>
    </main>
  );
}

async function Sheet({ params }: { params: Params }) {
  const { slug } = await params;
  const t = await getTranslations("Tables");

  const staff = await getStaffContext(slug);
  if (staff.status === "anonymous") redirect("/sign-in");
  if (staff.status === "forbidden" || staff.role !== "OWNER") notFound();

  const tables = await prisma.diningTable.findMany({
    where: { restaurantId: staff.restaurant.id },
    orderBy: { number: "asc" },
    select: { id: true, number: true, code: true },
  });
  const { url: baseUrl, isPublic } = getAppUrl();

  return (
    <>
      <div className="flex flex-wrap items-center justify-between gap-3 print:hidden">
        <h1 className="text-2xl font-bold">{t("title", { restaurant: staff.restaurant.name })}</h1>
        <div className="flex items-center gap-3 text-sm">
          <Link href={`/kitchen/${slug}/tables`} className="underline">
            {t("back")}
          </Link>
          <PrintButton />
        </div>
      </div>

      {!isPublic && (
        <p
          role="alert"
          className="mt-4 rounded-lg border-2 border-red-600 bg-red-50 p-4 font-medium text-red-800 print:hidden"
        >
          {t("localWarning", { url: baseUrl })}
        </p>
      )}

      {tables.length === 0 && <p className="mt-6 text-gray-500 print:hidden">{t("empty")}</p>}

      <div className="mt-6 grid gap-4 sm:grid-cols-2 print:mt-0 print:grid-cols-2 print:gap-[4mm]">
        {tables.map((table) => {
          const url = tableUrl(baseUrl, slug, table.code);
          const qr = qrSvgPath(url);
          return (
            <article
              key={table.id}
              className="flex break-inside-avoid flex-col items-center justify-center rounded-xl border p-4 text-center print:h-[88mm] print:rounded-none print:p-[4mm]"
            >
              <svg
                viewBox={`0 0 ${qr.size} ${qr.size}`}
                className="w-40 print:w-[48mm]"
                shapeRendering="crispEdges"
                role="img"
                aria-label={t("tableLabel", { number: table.number })}
              >
                <rect width={qr.size} height={qr.size} fill="#fff" />
                <path d={qr.path} fill="#000" />
              </svg>
              <p className="mt-2 text-2xl font-bold">{t("tableLabel", { number: table.number })}</p>
              <p className="text-sm">{staff.restaurant.name}</p>
              <div className="mt-1 text-sm">
                {SCAN_LINES.map((line) => (
                  <p key={line.lang} lang={line.lang} dir={line.dir}>
                    {line.text}
                  </p>
                ))}
              </div>
              <p dir="ltr" className="mt-1 break-all text-[9px] text-gray-500">
                {url}
              </p>
            </article>
          );
        })}
      </div>
    </>
  );
}

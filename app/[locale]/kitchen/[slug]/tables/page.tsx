import { Suspense } from "react";
import Link from "next/link";
import { notFound, redirect } from "next/navigation";
import { getTranslations } from "next-intl/server";
import { prisma } from "@/lib/prisma";
import { getStaffContext } from "@/lib/staff";
import { getAppUrl } from "@/lib/app-url";
import { tableUrl } from "@/lib/qr";
import { StaffTools } from "@/components/staff-tools";
import { isolate } from "@/lib/bidi";
import { AddTableForm, AddTablesForm, TableActions } from "./table-forms";
import { DemoBanner } from "@/components/demo-banner";

type Params = Promise<{ slug: string }>;

export default async function TablesPage({ params }: { params: Params }) {
  const t = await getTranslations("Tables");
  return (
    <main className="mx-auto max-w-2xl p-6">
      <Suspense fallback={<p className="text-muted">{t("loading")}</p>}>
        <Tables params={params} />
      </Suspense>
    </main>
  );
}

async function Tables({ params }: { params: Params }) {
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
  const { url: baseUrl } = getAppUrl();

  return (
    <>
      <DemoBanner isDemo={staff.restaurant.isDemo} />
      <header className="glass flex flex-wrap items-center justify-between gap-3 px-4 py-3">
        <h1 className="text-2xl font-bold">{t("title", { restaurant: isolate(staff.restaurant.name) })}</h1>
        <div className="flex flex-wrap items-center gap-2 text-sm">
          <Link href={`/kitchen/${slug}`} className="link inline-flex min-h-11 items-center">
            {t("back")}
          </Link>
          <StaffTools />
        </div>
      </header>

      {tables.length > 0 && (
        <p className="mt-4 text-sm">
          <Link href={`/kitchen/${slug}/tables/print`} className="btn btn-secondary btn-sm">
            {t("printLink")}
          </Link>
        </p>
      )}

      <section className="mt-6">
        {tables.length === 0 && <p className="text-muted">{t("empty")}</p>}
        <ul className="space-y-3">
          {tables.map((table) => (
            <li key={table.id} className="surface p-4">
              <div className="flex flex-wrap items-center justify-between gap-3">
                <p className="font-medium">{t("tableLabel", { number: table.number })}</p>
                <a
                  href={tableUrl(baseUrl, slug, table.code)}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="link inline-flex min-h-11 items-center text-sm"
                >
                  {t("openLink")}
                </a>
              </div>
              <div className="mt-3">
                <TableActions slug={slug} tableId={table.id} />
              </div>
            </li>
          ))}
        </ul>
      </section>

      <section className="mt-8 grid gap-6 sm:grid-cols-2">
        <div className="glass p-4">
          <h2 className="font-semibold">{t("addHeading")}</h2>
          <div className="mt-3">
            <AddTableForm slug={slug} />
          </div>
        </div>
        <div className="glass p-4">
          <h2 className="font-semibold">{t("bulkHeading")}</h2>
          <div className="mt-3">
            <AddTablesForm slug={slug} />
          </div>
        </div>
      </section>
    </>
  );
}

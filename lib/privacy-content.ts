// The privacy page's text (app/[locale]/privacy). Owner-approved French text, Dec 20, 2026; English and Arabic are
// translations of it, and the French version is the reference. It lives here and not in messages/*.json, because every
// message is sent to the browser with every page. Change a fact here when the code that it describes changes, in all
// three languages, and move PRIVACY_UPDATED.
//
// Inline marks: **bold**, `code` (always left to right), [[left-to-right text such as a company address]]. E-mail
// addresses and https URLs become links.
import type { routing } from "@/i18n/routing";

/** The "last update" date shown on the page. Fixed here: never the date of the build. */
export const PRIVACY_UPDATED = "2026-12-25";

export type Block = { h3: string } | { p: string } | { list: string[] } | { table: { head: string[]; rows: string[][] } };
export type PrivacyContent = {
  metaTitle: string;
  title: string;
  summaryTitle: string;
  summary: string[];
  /** Only in the translations. */
  reference?: string;
  beta: string;
  sections: { id: string; title: string; blocks: Block[] }[];
  updated: string; // "{date}"
};

const MAIL = "prodjc.contact@gmail.com";
const SUPABASE = "[[Supabase Pte. Ltd., 65 Chulia Street #38-02/03, OCBC Centre]]";
const VERCEL = "[[Vercel Inc., 440 N Barranca Ave #4133, Covina, CA 91723]]";
const WHATSAPP = "[[WhatsApp LLC (1 Meta Way, Menlo Park, CA 94025)]]";
const GOOGLE = "[[Google LLC]]";
const GOOGLE_ADDRESS = "[[1600 Amphitheatre Parkway, Mountain View, CA 94043]]";
const CNDP_ADDRESS = "[[Avenue Al Arz, Secteur 4, M1, Hay Riad, Rabat]]";
const CNDP_MAIL = "contact@cndp.ma";

const fr: PrivacyContent = {
  metaTitle: "Confidentialité – Kadence",
  title: "Confidentialité",
  summaryTitle: "En bref",
  summary: [
    "Les clients commandent sans donner de nom, de téléphone ni de compte.",
    "Les commandes, les notes et les comptes **ne sont pas supprimés automatiquement**.",
    "Certaines adresses IP sont enregistrées, pour la sécurité. Aucune publicité.",
    `Voir, corriger ou supprimer vos données : **${MAIL}**.`,
  ],
  beta: "Kadence est en **bêta non commerciale**.",
  sections: [
    {
      id: "who",
      title: "Qui nous sommes",
      blocks: [
        { p: "Kadence est un produit JC PROD, développé par Soufiane AIT ALI, développeur à l'agence JC PROD, à Agadir (Maroc)." },
        { p: `Contact : ${MAIL}` },
      ],
    },
    {
      id: "data",
      title: "Ce que nous enregistrons",
      blocks: [
        { h3: "Vous commandez à une table" },
        {
          list: [
            "Les plats et options choisis, le prix, la table et l'heure.",
            "La note que vous écrivez pour la cuisine (facultative).",
            "Une empreinte codée de votre adresse IP, pour limiter les abus quand l'écran suit votre commande.",
          ],
        },
        { p: "Nous ne demandons ni nom, ni téléphone, ni compte." },
        { p: "**N'écrivez pas d'informations sensibles dans la note**, par exemple sur votre santé (maladie, allergie), votre religion ou votre identité. Pour une allergie, parlez directement au personnel." },
        { h3: "Vous travaillez dans un restaurant (responsable, cuisine, service)" },
        {
          list: [
            "Nom, adresse e-mail et rôle. Le mot de passe n'est pas gardé en clair, seulement sous forme codée.",
            "Pour une invitation : l'adresse e-mail invitée, le rôle et la personne qui invite.",
            "À la connexion : **votre adresse IP**, le type de navigateur et la date.",
            "Lors des appels de connexion et de déconnexion : **l'adresse IP**, pour bloquer les essais répétés.",
            "Les mouvements de stock que vous enregistrez, avec votre nom et la note ajoutée.",
          ],
        },
        { h3: "Vous visitez le site" },
        {
          list: [
            "La mesure d'audience de la page d'accueil (voir plus bas).",
            "Le formulaire de contact n'envoie rien à Kadence : il prépare un message dans WhatsApp ou dans votre messagerie. Nous ne le recevons que si vous l'envoyez.",
            "La démonstration : à la connexion, le type de navigateur et une empreinte codée de votre adresse IP ; à la déconnexion, votre adresse IP, gardée jusqu'à un jour pour bloquer les abus, puis effacée.",
          ],
        },
        { p: "**La démonstration est partagée.** Tout ce que vous y tapez peut être vu par d'autres visiteurs. Elle est remise à zéro chaque jour. **N'y entrez aucune donnée réelle.**" },
        { p: "Comme tout site, nos hébergeurs tiennent aussi des **journaux techniques** (adresse IP, adresse de la page demandée, navigateur)." },
      ],
    },
    {
      id: "why",
      title: "Pourquoi",
      blocks: [
        {
          list: [
            "Transmettre votre commande et vous montrer son avancement.",
            "Faire fonctionner le restaurant : cuisine, service, stock, ventes.",
            "Protéger le service contre les abus.",
            "Savoir combien de personnes visitent la page d'accueil.",
            "Répondre à vos messages.",
          ],
        },
      ],
    },
    {
      id: "access",
      title: "Qui peut voir",
      blocks: [
        {
          list: [
            "**Le restaurant** voit et utilise les commandes de ses clients, y compris les notes : toute son équipe pour préparer et servir, le responsable pour suivre les ventes. Pour une question sur une commande, vous pouvez contacter le restaurant ou nous écrire.",
            "**Le responsable du restaurant** voit les noms et e-mails de son équipe et qui a modifié le stock.",
            "**JC PROD** a un accès technique à toutes les données, pour faire fonctionner le service.",
            "**Les hébergeurs** ci-dessous, pour l'hébergement.",
            "Les **photos de plats sont publiques** : toute personne qui a leur lien peut les voir.",
          ],
        },
      ],
    },
    {
      id: "hosting",
      title: "Où c'est hébergé",
      blocks: [
        {
          table: {
            head: ["Entreprise", "Rôle", "Lieu principal"],
            rows: [
              [`${SUPABASE}, Singapour [[049513]]`, "Base de données et signal « nouvelle commande » en cuisine", "Irlande"],
              [`${VERCEL}, États-Unis`, "Site, fonctions du serveur, photos, mesure d'audience", "Fonctions et photos à Dublin (Irlande) ; diffusion des pages par un réseau mondial"],
            ],
          },
        },
        { p: `Si vous nous contactez : ${WHATSAPP}, États-Unis, ou ${GOOGLE} pour notre messagerie Gmail (${GOOGLE_ADDRESS}, États-Unis).` },
        { p: "Ces entreprises ne sont pas marocaines : des données sont traitées hors du Maroc, et peuvent l'être aussi hors d'Irlande et de l'Union européenne." },
      ],
    },
    {
      id: "retention",
      title: "Combien de temps",
      blocks: [
        {
          table: {
            head: ["Données", "Durée"],
            rows: [
              ["Commandes et notes, comptes, équipes, stock, invitations utilisées ou expirées", "**Pas de suppression automatique**"],
              ["Connexion (avec l'IP et le navigateur)", "Effacée à la déconnexion ; sinon environ 30 jours après son expiration (elle dure 7 jours, prolongés à l'usage)"],
              ["IP et empreintes contre les abus", "Effacées par un nettoyage quotidien, après un jour"],
              ["Démonstration", "Remise à zéro chaque jour"],
              ["Mesure d'audience", "Consultable au moins 1 mois ; Vercel peut la garder plus longtemps"],
              ["Journaux des hébergeurs", "Durée fixée par chaque hébergeur"],
              ["Messages que vous nous envoyez", "Pas de suppression automatique ; supprimés sur demande"],
            ],
          },
        },
        { p: "Nous faisons parfois des copies manuelles de la base de données. Elles ne sont pas effacées automatiquement." },
      ],
    },
    {
      id: "cookies",
      title: "Cookies et stockage dans le navigateur",
      blocks: [
        {
          table: {
            head: ["Nom", "Sert à", "Durée"],
            rows: [
              ["`better-auth.session_token` (et deux cookies techniques associés)", "Rester connecté (équipes et démonstration)", "7 jours, prolongés à l'usage"],
              ["`NEXT_LOCALE`", "Retenir la langue choisie", "Jusqu'à la fermeture du navigateur"],
              ["`kadence-theme`", "Thème clair ou sombre", "Jusqu'à ce que vous l'effaciez"],
              ["`kadence-glass`", "Alléger l'affichage sur un téléphone lent", "Le temps de l'onglet"],
              ["`kadence-basket:…`", "Garder votre panier et vos notes si la page est rechargée ou l'envoi échoue", "Jusqu'à la confirmation de la commande ; au plus le temps de l'onglet (ignoré après 2 heures)"],
              ["`kadence-order:…`", "Afficher le suivi de votre commande", "Le temps de l'onglet (ignoré après 2 heures)"],
            ],
          },
        },
        { p: "Aucun cookie publicitaire." },
      ],
    },
    {
      id: "analytics",
      title: "Mesure d'audience",
      blocks: [
        { p: "Nous utilisons Vercel Web Analytics **uniquement sur la page d'accueil publique**, sans cookie. Elle n'est pas présente sur les menus, les commandes ni le tableau de bord." },
        { p: "Elle peut enregistrer : la date, l'adresse de la page (sans ses paramètres), le site d'où vous venez, le pays, la région ou la ville approximatifs, le type d'appareil, le système et le navigateur. Selon Vercel, le visiteur est reconnu par une empreinte calculée à partir de la requête, abandonnée après 24 heures." },
      ],
    },
    {
      id: "rights",
      title: "Vos demandes : accès, correction, suppression, opposition",
      blocks: [
        { p: `Écrivez à **${MAIL}**. Les demandes sont **traitées à la main** ; il n'y a pas de bouton dans l'application.` },
        {
          list: [
            "Client : indiquez le restaurant, la table, la date et l'heure approximative, sinon nous ne pouvons pas retrouver la commande.",
            "Équipe : écrivez depuis l'adresse de votre compte.",
          ],
        },
        { p: "Nous pouvons vous demander de prouver que les données vous concernent. Certaines données liées à l'historique d'un restaurant (par exemple les mouvements de stock) sont plus difficiles à supprimer ; nous vous dirons ce qui est possible. Le responsable d'un restaurant peut retirer un membre de son équipe depuis l'application : l'accès s'arrête aussitôt et la personne est déconnectée de tous ses appareils ; si elle n'appartient à aucun autre restaurant, son adresse e-mail et son mot de passe sont effacés, et seul son nom reste dans l'historique du stock." },
      ],
    },
    {
      id: "contact",
      title: "Nous contacter, et la CNDP",
      blocks: [
        { p: `JC PROD : ${MAIL} – Agadir, Maroc.` },
        { p: `Vous pouvez aussi vous adresser à la **Commission nationale de contrôle de la protection des données à caractère personnel (CNDP)** : ${CNDP_ADDRESS} – ${CNDP_MAIL} – plaintes : plainte@cndp.ma – https://www.cndp.ma` },
      ],
    },
  ],
  updated: "Dernière mise à jour : {date}.",
};

const en: PrivacyContent = {
  metaTitle: "Privacy – Kadence",
  title: "Privacy",
  summaryTitle: "In short",
  summary: [
    "Customers order without giving a name, a phone number or an account.",
    "Orders, notes and accounts **are not deleted automatically**.",
    "Some IP addresses are recorded, for security. No advertising.",
    `To see, correct or delete your data: **${MAIL}**.`,
  ],
  reference: "This is a translation. The French version is the reference.",
  beta: "Kadence is in a **non-commercial beta**.",
  sections: [
    {
      id: "who",
      title: "Who we are",
      blocks: [
        { p: "Kadence is a JC PROD product, developed by Soufiane AIT ALI, developer at the JC PROD agency, in Agadir (Morocco)." },
        { p: `Contact: ${MAIL}` },
      ],
    },
    {
      id: "data",
      title: "What we record",
      blocks: [
        { h3: "You order at a table" },
        {
          list: [
            "The dishes and options you chose, the price, the table and the time.",
            "The note you write for the kitchen (optional).",
            "A coded fingerprint of your IP address, to limit abuse while the screen follows your order.",
          ],
        },
        { p: "We do not ask for a name, a phone number or an account." },
        { p: "**Do not write sensitive information in the note**, for example about your health (illness, allergy), your religion or your identity. For an allergy, speak directly to the staff." },
        { h3: "You work in a restaurant (manager, kitchen, service)" },
        {
          list: [
            "Name, email address and role. The password is not kept as typed, only in coded form.",
            "For an invitation: the invited email address, the role and the person who invites.",
            "When you sign in: **your IP address**, the type of browser and the date.",
            "On sign-in and sign-out calls: **the IP address**, to block repeated attempts.",
            "The stock movements you record, with your name and the note you added.",
          ],
        },
        { h3: "You visit the site" },
        {
          list: [
            "Audience measurement on the home page (see below).",
            "The contact form sends nothing to Kadence: it prepares a message in WhatsApp or in your email app. We receive it only if you send it.",
            "The demo: when you sign in, the type of browser and a coded fingerprint of your IP address; when you sign out, your IP address, kept for up to one day to block abuse, then deleted.",
          ],
        },
        { p: "**The demo is shared.** Anything you type there can be seen by other visitors. It is reset every day. **Do not enter any real data.**" },
        { p: "Like any site, our hosting companies also keep **technical logs** (IP address, address of the page requested, browser)." },
      ],
    },
    {
      id: "why",
      title: "Why",
      blocks: [
        {
          list: [
            "To send your order and show you its progress.",
            "To run the restaurant: kitchen, service, stock, sales.",
            "To protect the service against abuse.",
            "To know how many people visit the home page.",
            "To answer your messages.",
          ],
        },
      ],
    },
    {
      id: "access",
      title: "Who can see it",
      blocks: [
        {
          list: [
            "**The restaurant** sees and uses its customers' orders, including the notes: its whole team to prepare and serve, the manager to follow sales. For a question about an order, you can contact the restaurant or write to us.",
            "**The restaurant manager** sees the names and email addresses of the team and who changed the stock.",
            "**JC PROD** has technical access to all data, to run the service.",
            "**The hosting companies** below, to host it.",
            "**Dish photos are public**: anyone who has their link can see them.",
          ],
        },
      ],
    },
    {
      id: "hosting",
      title: "Where it is hosted",
      blocks: [
        {
          table: {
            head: ["Company", "Role", "Main location"],
            rows: [
              [`${SUPABASE}, Singapore [[049513]]`, "Database and the “new order” signal in the kitchen", "Ireland"],
              [`${VERCEL}, United States`, "Website, server functions, photos, audience measurement", "Functions and photos in Dublin (Ireland); pages delivered by a worldwide network"],
            ],
          },
        },
        { p: `If you contact us: ${WHATSAPP}, United States, or ${GOOGLE} for our Gmail mailbox (${GOOGLE_ADDRESS}, United States).` },
        { p: "These companies are not Moroccan: data is processed outside Morocco, and may also be processed outside Ireland and the European Union." },
      ],
    },
    {
      id: "retention",
      title: "How long",
      blocks: [
        {
          table: {
            head: ["Data", "Duration"],
            rows: [
              ["Orders and notes, accounts, teams, stock, used or expired invitations", "**No automatic deletion**"],
              ["Sign-in (with the IP address and browser)", "Erased when you sign out; otherwise about 30 days after it expires (it lasts 7 days, extended with use)"],
              ["IP addresses and fingerprints against abuse", "Erased by a daily clean-up, after one day"],
              ["Demo", "Reset every day"],
              ["Audience measurement", "Can be viewed for at least 1 month; Vercel may keep it longer"],
              ["Hosting companies' logs", "Duration set by each hosting company"],
              ["Messages you send us", "No automatic deletion; deleted on request"],
            ],
          },
        },
        { p: "We sometimes make manual copies of the database. They are not erased automatically." },
      ],
    },
    {
      id: "cookies",
      title: "Cookies and browser storage",
      blocks: [
        {
          table: {
            head: ["Name", "Used to", "Duration"],
            rows: [
              ["`better-auth.session_token` (and two related technical cookies)", "Stay signed in (teams and demo)", "7 days, extended with use"],
              ["`NEXT_LOCALE`", "Remember the chosen language", "Until you close the browser"],
              ["`kadence-theme`", "Light or dark theme", "Until you erase it"],
              ["`kadence-glass`", "Lighter display on a slow phone", "As long as the tab is open"],
              ["`kadence-basket:…`", "Keep your basket and notes if the page reloads or sending fails", "Until the order is confirmed; at most while the tab is open (ignored after 2 hours)"],
              ["`kadence-order:…`", "Show the progress of your order", "As long as the tab is open (ignored after 2 hours)"],
            ],
          },
        },
        { p: "No advertising cookies." },
      ],
    },
    {
      id: "analytics",
      title: "Audience measurement",
      blocks: [
        { p: "We use Vercel Web Analytics **only on the public home page**, without cookies. It is not on the menus, the orders or the dashboard." },
        { p: "It may record: the date, the page address (without its parameters), the site you came from, the approximate country, region or city, the type of device, the system and the browser. According to Vercel, a visitor is recognised by a fingerprint computed from the request, dropped after 24 hours." },
      ],
    },
    {
      id: "rights",
      title: "Your requests: access, correction, deletion, objection",
      blocks: [
        { p: `Write to **${MAIL}**. Requests are **handled by hand**; there is no button in the application.` },
        {
          list: [
            "Customer: give the restaurant, the table, the date and the approximate time, otherwise we cannot find the order.",
            "Team: write from your account's email address.",
          ],
        },
        { p: "We may ask you to show that the data is about you. Some data tied to a restaurant's history (for example stock movements) is harder to delete; we will tell you what is possible. A restaurant manager can remove a team member in the app: access stops at once and the person is signed out of every device; if they belong to no other restaurant, their email address and password are erased, and only their name stays in the stock history." },
      ],
    },
    {
      id: "contact",
      title: "Contact us, and the CNDP",
      blocks: [
        { p: `JC PROD: ${MAIL} – Agadir, Morocco.` },
        { p: `You can also contact the Moroccan data protection commission, the **CNDP** (Commission nationale de contrôle de la protection des données à caractère personnel): ${CNDP_ADDRESS} – ${CNDP_MAIL} – complaints: plainte@cndp.ma – https://www.cndp.ma` },
      ],
    },
  ],
  updated: "Last update: {date}.",
};

const ar: PrivacyContent = {
  metaTitle: "الخصوصية – Kadence",
  title: "الخصوصية",
  summaryTitle: "باختصار",
  summary: [
    "يطلب الزبناء دون تقديم اسم أو رقم هاتف أو حساب.",
    "الطلبات والملاحظات والحسابات **لا تُحذف تلقائياً**.",
    "تُسجَّل بعض عناوين IP لأغراض الأمان. لا توجد إعلانات.",
    `للاطلاع على بياناتك أو تصحيحها أو حذفها: **${MAIL}**.`,
  ],
  reference: "هذه ترجمة. النسخة الفرنسية هي المرجع.",
  beta: "Kadence في **مرحلة تجريبية غير تجارية**.",
  sections: [
    {
      id: "who",
      title: "من نحن",
      blocks: [
        { p: "Kadence منتج من JC PROD، طوّره Soufiane AIT ALI، مطوّر في وكالة JC PROD، بأكادير (المغرب)." },
        { p: `للتواصل: ${MAIL}` },
      ],
    },
    {
      id: "data",
      title: "ما الذي نسجّله",
      blocks: [
        { h3: "عندما تطلب من الطاولة" },
        {
          list: [
            "الأطباق والخيارات المختارة، والثمن، والطاولة، والساعة.",
            "الملاحظة التي تكتبها للمطبخ (اختيارية).",
            "بصمة مشفّرة لعنوان IP الخاص بك، للحدّ من إساءة الاستعمال أثناء تتبّع الشاشة لطلبك.",
          ],
        },
        { p: "لا نطلب اسماً ولا رقم هاتف ولا حساباً." },
        { p: "**لا تكتب معلومات حساسة في الملاحظة**، مثلاً عن صحتك (مرض، حساسية) أو دينك أو هويتك. في حالة الحساسية، تحدّث مباشرة إلى العاملين." },
        { h3: "عندما تعمل في مطعم (المسؤول، المطبخ، الخدمة)" },
        {
          list: [
            "الاسم وعنوان البريد الإلكتروني والدور. لا تُحفظ كلمة المرور كما هي، بل في صيغة مشفّرة فقط.",
            "عند الدعوة: البريد الإلكتروني للمدعو، والدور، والشخص الذي يدعو.",
            "عند تسجيل الدخول: **عنوان IP الخاص بك**، ونوع المتصفح، والتاريخ.",
            "عند طلبات تسجيل الدخول والخروج: **عنوان IP**، لمنع المحاولات المتكررة.",
            "حركات المخزون التي تسجّلها، مع اسمك والملاحظة المضافة.",
          ],
        },
        { h3: "عندما تزور الموقع" },
        {
          list: [
            "قياس زيارات الصفحة الرئيسية (انظر أسفله).",
            "نموذج التواصل لا يرسل شيئاً إلى Kadence: إنه يهيّئ رسالة في WhatsApp أو في بريدك الإلكتروني. لا نتوصل بها إلا إذا أرسلتها.",
            "العرض التجريبي: عند تسجيل الدخول، نوع المتصفح وبصمة مشفّرة لعنوان IP الخاص بك؛ وعند تسجيل الخروج، عنوان IP الخاص بك، يُحفظ لمدة تصل إلى يوم واحد لمنع إساءة الاستعمال، ثم يُحذف.",
          ],
        },
        { p: "**العرض التجريبي مشترك.** كل ما تكتبه فيه يمكن أن يراه زوار آخرون. يُعاد ضبطه كل يوم. **لا تُدخل أي بيانات حقيقية.**" },
        { p: "مثل أي موقع، تحتفظ الشركات المستضيفة أيضاً **بسجلات تقنية** (عنوان IP، وعنوان الصفحة المطلوبة، والمتصفح)." },
      ],
    },
    {
      id: "why",
      title: "لماذا",
      blocks: [
        {
          list: [
            "لإرسال طلبك وإظهار مدى تقدّمه.",
            "لتشغيل المطعم: المطبخ والخدمة والمخزون والمبيعات.",
            "لحماية الخدمة من إساءة الاستعمال.",
            "لمعرفة عدد الأشخاص الذين يزورون الصفحة الرئيسية.",
            "للرد على رسائلك.",
          ],
        },
      ],
    },
    {
      id: "access",
      title: "من يمكنه الاطلاع",
      blocks: [
        {
          list: [
            "**المطعم** يرى طلبات زبنائه ويستعملها، بما فيها الملاحظات: فريقه كله للتحضير والخدمة، والمسؤول لتتبّع المبيعات. إذا كان لديك سؤال حول طلب، يمكنك التواصل مع المطعم أو مراسلتنا.",
            "**مسؤول المطعم** يرى أسماء وعناوين البريد الإلكتروني لفريقه ومن غيّر المخزون.",
            "**JC PROD** لديها وصول تقني إلى جميع البيانات، لتشغيل الخدمة.",
            "**الشركات المستضيفة** المذكورة أسفله، من أجل الاستضافة.",
            "**صور الأطباق عمومية**: يمكن لأي شخص لديه رابطها أن يراها.",
          ],
        },
      ],
    },
    {
      id: "hosting",
      title: "أين تُستضاف",
      blocks: [
        {
          table: {
            head: ["الشركة", "الدور", "المكان الرئيسي"],
            rows: [
              [`${SUPABASE}، سنغافورة [[049513]]`, "قاعدة البيانات وإشارة «طلب جديد» في المطبخ", "أيرلندا"],
              [`${VERCEL}، الولايات المتحدة`, "الموقع، ووظائف الخادم، والصور، وقياس الزيارات", "الوظائف والصور في دبلن (أيرلندا)؛ وتوزيع الصفحات عبر شبكة عالمية"],
            ],
          },
        },
        { p: `إذا تواصلت معنا: ${WHATSAPP}، الولايات المتحدة، أو ${GOOGLE} بالنسبة لبريدنا Gmail (${GOOGLE_ADDRESS}، الولايات المتحدة).` },
        { p: "هذه الشركات ليست مغربية: تُعالَج بيانات خارج المغرب، ويمكن أن تُعالَج أيضاً خارج أيرلندا والاتحاد الأوروبي." },
      ],
    },
    {
      id: "retention",
      title: "مدة الاحتفاظ",
      blocks: [
        {
          table: {
            head: ["البيانات", "المدة"],
            rows: [
              ["الطلبات والملاحظات، والحسابات، والفرق، والمخزون، والدعوات المستعملة أو المنتهية", "**لا حذف تلقائياً**"],
              ["تسجيل الدخول (مع عنوان IP والمتصفح)", "يُمحى عند تسجيل الخروج؛ وإلا بعد حوالي 30 يوماً من انتهاء صلاحيته (مدته 7 أيام، تُمدَّد مع الاستعمال)"],
              ["عناوين IP والبصمات ضد إساءة الاستعمال", "تُمحى بتنظيف يومي، بعد يوم واحد"],
              ["العرض التجريبي", "يُعاد ضبطه كل يوم"],
              ["قياس الزيارات", "يمكن الاطلاع عليه لمدة شهر على الأقل؛ وقد تحتفظ به Vercel مدة أطول"],
              ["سجلات الشركات المستضيفة", "مدة تحددها كل شركة مستضيفة"],
              ["الرسائل التي ترسلها إلينا", "لا حذف تلقائياً؛ تُحذف عند الطلب"],
            ],
          },
        },
        { p: "نقوم أحياناً بنسخ قاعدة البيانات يدوياً. لا تُمحى هذه النسخ تلقائياً." },
      ],
    },
    {
      id: "cookies",
      title: "ملفات الارتباط والتخزين في المتصفح",
      blocks: [
        {
          table: {
            head: ["الاسم", "الغرض", "المدة"],
            rows: [
              ["`better-auth.session_token` (وملفّا ارتباط تقنيان مرتبطان به)", "البقاء متصلاً (الفرق والعرض التجريبي)", "7 أيام، تُمدَّد مع الاستعمال"],
              ["`NEXT_LOCALE`", "تذكّر اللغة المختارة", "إلى أن تغلق المتصفح"],
              ["`kadence-theme`", "المظهر الفاتح أو الداكن", "إلى أن تمحوه"],
              ["`kadence-glass`", "تخفيف العرض على هاتف بطيء", "طيلة فتح علامة التبويب"],
              ["`kadence-basket:…`", "الاحتفاظ بسلتك وملاحظاتك إذا أُعيد تحميل الصفحة أو فشل الإرسال", "إلى أن يتأكد الطلب؛ وعلى الأكثر طيلة فتح علامة التبويب (يُتجاهل بعد ساعتين)"],
              ["`kadence-order:…`", "إظهار تتبّع طلبك", "طيلة فتح علامة التبويب (يُتجاهل بعد ساعتين)"],
            ],
          },
        },
        { p: "لا توجد ملفات ارتباط إعلانية." },
      ],
    },
    {
      id: "analytics",
      title: "قياس الزيارات",
      blocks: [
        { p: "نستعمل Vercel Web Analytics **على الصفحة الرئيسية العمومية فقط**، دون ملفات ارتباط. وهو غير موجود في قوائم الطعام ولا في الطلبات ولا في لوحة التحكم." },
        { p: "يمكن أن يسجّل: التاريخ، وعنوان الصفحة (دون معاملاته)، والموقع الذي جئت منه، والبلد أو الجهة أو المدينة بشكل تقريبي، ونوع الجهاز، والنظام، والمتصفح. وحسب Vercel، يُتعرَّف على الزائر ببصمة تُحسب انطلاقاً من الطلب المرسل إلى الخادم، ويُتخلى عنها بعد 24 ساعة." },
      ],
    },
    {
      id: "rights",
      title: "طلباتك: الاطلاع، التصحيح، الحذف، الاعتراض",
      blocks: [
        { p: `راسلنا على **${MAIL}**. تُعالَج الطلبات **يدوياً**؛ لا يوجد زر لذلك في التطبيق.` },
        {
          list: [
            "الزبون: اذكر المطعم، والطاولة، والتاريخ، والساعة التقريبية، وإلا فلن نتمكن من العثور على الطلب.",
            "الفريق: راسلنا من عنوان البريد الإلكتروني لحسابك.",
          ],
        },
        { p: "قد نطلب منك إثبات أن البيانات تخصّك. بعض البيانات المرتبطة بتاريخ المطعم (مثل حركات المخزون) يصعب حذفها؛ سنخبرك بما هو ممكن. يستطيع مسؤول المطعم إزالة أحد أعضاء فريقه من التطبيق: يتوقف الوصول فوراً ويتم تسجيل خروج الشخص من جميع أجهزته؛ وإذا لم يكن ينتمي إلى مطعم آخر يُمحى بريده الإلكتروني وكلمة مروره، ولا يبقى في سجل المخزون سوى اسمه." },
      ],
    },
    {
      id: "contact",
      title: "التواصل معنا، واللجنة الوطنية (CNDP)",
      blocks: [
        { p: `JC PROD: ${MAIL} – أكادير، المغرب.` },
        { p: `يمكنك أيضاً التوجه إلى **اللجنة الوطنية لمراقبة حماية المعطيات ذات الطابع الشخصي (CNDP)**: ${CNDP_ADDRESS} – ${CNDP_MAIL} – للشكايات: plainte@cndp.ma – https://www.cndp.ma` },
      ],
    },
  ],
  updated: "آخر تحديث: {date}.",
};

export const PRIVACY: Record<(typeof routing.locales)[number], PrivacyContent> = { en, fr, ar };

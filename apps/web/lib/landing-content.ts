export type LandingSurfaceTheme = "light" | "alt" | "dark";

export type LandingStorySceneKind =
  | "keep-current"
  | "upcoming"
  | "budgets-goals-plans"
  | "spensa-mcp"
  | "vehicles-analytics";

export interface LandingLink {
  readonly label: string;
  readonly href: string;
}

export interface LandingHeroLineItem {
  readonly id: string;
  readonly iconKind:
    | "rent"
    | "insurance"
    | "netflix"
    | "card"
    | "goal"
    | "groceries"
    | "shopping"
    | "movie";
  readonly label: string;
  readonly dueDate: string;
  readonly amount: string;
  readonly logoSrc?: string;
  readonly logoAlt?: string;
  readonly isDynamicSlot?: boolean;
}

export interface LandingHeroConfig {
  readonly eyebrow: string;
  readonly headline: string;
  readonly supportingCopy: string;
  readonly primaryCta: LandingLink;
  readonly secondaryCta: LandingLink;
  readonly scene: {
    readonly safeToSpendLabel: string;
    readonly ownedPills: ReadonlyArray<{
      readonly id: "bank" | "cash";
      readonly label: string;
    }>;
    readonly ownedCashAmount: number;
    readonly reservedAmount: number;
    readonly optionalSpendToggleLabel: string;
    readonly optionalSpendAmount: number;
    readonly separateItems: ReadonlyArray<{
      readonly id: "separate" | "credit" | "investments";
      readonly text: string;
    }>;
    readonly items: ReadonlyArray<LandingHeroLineItem>;
    readonly rotatingSets: ReadonlyArray<ReadonlyArray<LandingHeroLineItem>>;
  };
}

export interface LandingStorySection {
  readonly id: string;
  readonly enabled: boolean;
  readonly theme: LandingSurfaceTheme;
  readonly layout: "centered" | "centered-wide" | "split-visual-left" | "split-copy-left" | "compact-band";
  readonly eyebrow: string;
  readonly headline: string;
  readonly copy: string;
  readonly sceneType: LandingStorySceneKind;
}

export interface LandingActivityRow {
  readonly id: string;
  readonly merchant: string;
  readonly meta: string;
  readonly kind: "income" | "expense";
  readonly amount: string;
  readonly logoSrc?: string;
  readonly logoAlt?: string;
  readonly iconKind?: "fuel" | "coffee";
}

export interface LandingKeepCurrentSceneData {
  readonly accounts: ReadonlyArray<{
    readonly type: string;
    readonly name: string;
    readonly amount: string;
    readonly logoSrc?: string;
    readonly logoAlt?: string;
  }>;
  readonly tabs: ReadonlyArray<{
    readonly id: "activity" | "statement" | "receipt" | "gmail";
    readonly label: string;
  }>;
  readonly activityRows: ReadonlyArray<LandingActivityRow>;
  readonly activityRowSets: ReadonlyArray<ReadonlyArray<LandingActivityRow>>;
  readonly statementSteps: ReadonlyArray<string>;
  readonly statementFileLabel: string;
  readonly statementTargetAccount: string;
  readonly statementCompletedHeading: string;
  readonly statementCompletedDetail: string;
  readonly statementAnalyzingHeading: string;
  readonly statementAnalyzingDetail: string;
  readonly statementAnalyzingChecklist: ReadonlyArray<string>;
  readonly statementAddingHeading: string;
  readonly statementAddingDetail: string;
  readonly statementAddingChecklist: ReadonlyArray<string>;
  readonly statementRows: ReadonlyArray<{
    readonly id: string;
    readonly merchant: string;
    readonly dateLabel: string;
    readonly category: string;
    readonly amount: string;
    readonly defaultStatus: "Pending" | "Accepted";
    readonly logoSrc?: string;
    readonly logoAlt?: string;
    readonly iconKind?: "coffee";
  }>;
  readonly receiptHeaderLabel: string;
  readonly receiptProviderPills: ReadonlyArray<{
    readonly id: "claude" | "chatgpt" | "gemini";
    readonly label: string;
    readonly logoSrc: string;
    readonly logoAlt: string;
  }>;
  readonly receiptExamples: ReadonlyArray<{
    readonly id: "cafe" | "zepto";
    readonly tabLabel: string;
    readonly fileName: string;
    readonly fileSummary: string;
    readonly userPrompt: string;
    readonly assistantReply: string;
    readonly proposalTitle: string;
    readonly proposalDetail: string;
    readonly confirmButtonLabel: string;
    readonly confirmedBadgeLabel: string;
    readonly fields: ReadonlyArray<{
      readonly label: string;
      readonly value: string;
    }>;
    readonly lineItems?: ReadonlyArray<{
      readonly label: string;
      readonly amount: string;
    }>;
  }>;
  readonly gmailLogoSrc: string;
  readonly gmailLogoAlt: string;
  readonly gmailSyncBadge: string;
  readonly gmailHeading: string;
  readonly gmailSubtext: string;
  readonly gmailRows: ReadonlyArray<{
    readonly id: string;
    readonly merchant: string;
    readonly emailSummary: string;
    readonly dateLabel: string;
    readonly accountLabel: string;
    readonly categoryLabel: string;
    readonly amount: string;
    readonly logoSrc?: string;
    readonly logoAlt?: string;
  }>;
}

export interface LandingUpcomingSceneData {
  readonly items: ReadonlyArray<{
    readonly id: string;
    readonly title: string;
    readonly dueDate: string;
    readonly schedule: string;
    readonly accountNote: string;
    readonly amount: string;
    readonly logoSrc?: string;
    readonly logoAlt?: string;
    readonly iconKind?: "rent" | "insurance" | "card" | "utility" | "fitness";
    readonly reserveProgress?: {
      readonly reservedLabel: string;
      readonly percent: number;
    };
  }>;
}

export interface LandingBudgetsGoalsPlansSceneData {
  readonly tabs: ReadonlyArray<{
    readonly id: "budgets" | "goals" | "smart-save" | "plans";
    readonly label: string;
  }>;
  readonly budgetsList: ReadonlyArray<{
    readonly id: string;
    readonly category: string;
    readonly iconKind:
      | "groceries"
      | "dining"
      | "transport"
      | "utilities"
      | "shopping"
      | "subscriptions"
      | "health"
      | "entertainment"
      | "travel";
    readonly spent: string;
    readonly remaining: string;
    readonly limit: string;
    readonly percent: number;
    readonly alertBadge?: string;
  }>;
  readonly budgetAlertNote: string;
  readonly goalName: string;
  readonly goalTarget: string;
  readonly currentGoalSaved: number;
  readonly baseSafeToSpend: number;
  readonly extraReserveAmount: number;
  readonly goalReminderNote: string;
  readonly smartSaveExamples: ReadonlyArray<{
    readonly id: "example-987" | "example-350";
    readonly label: string;
    readonly spent: string;
    readonly roundedTo: string;
    readonly savedAmount: string;
    readonly rangeLabel: string;
  }>;
  readonly smartSaveTiers: ReadonlyArray<{
    readonly range: string;
    readonly rule: string;
  }>;
  readonly smartSaveNote: string;
  readonly planPhotoSrc: string;
  readonly planPhotoAlt: string;
  readonly planTitle: string;
  readonly planDates: string;
  readonly planTotal: string;
  readonly planItems: ReadonlyArray<{
    readonly id: string;
    readonly iconKind: "flights" | "stay" | "meals" | "cabs";
    readonly item: string;
    readonly category: string;
    readonly estimate: string;
  }>;
}

export interface LandingSpensaMcpSceneData {
  readonly assistantLogoSrc: string;
  readonly assistantName: string;
  readonly providers: ReadonlyArray<{
    readonly id: "claude" | "chatgpt" | "gemini" | "mcp";
    readonly label: string;
    readonly logoSrc: string;
    readonly logoAlt: string;
  }>;
  readonly userQuestion: string;
  readonly assistantReply: string;
  readonly proposalTitle: string;
  readonly proposalDetail: string;
  readonly proposalChannelNote: string;
  readonly confirmLabel: string;
  readonly cancelLabel: string;
  readonly resetLabel: string;
  readonly pendingStatus: string;
  readonly confirmedStatus: string;
  readonly cancelledStatus: string;
}

export interface LandingVehicleExample {
  readonly id: string;
  readonly vehicleType: "bike" | "car";
  readonly vehiclePhotoSrc: string;
  readonly vehiclePhotoAlt: string;
  readonly vehicleName: string;
  readonly vehicleDetail: string;
  readonly serviceBadge: string;
  readonly frequencyPromptLabel: string;
  readonly frequencyOptions: ReadonlyArray<{
    readonly id: "monthly" | "twice-monthly" | "weekly";
    readonly label: string;
    readonly cadenceLabel: string;
    readonly mileageValue: string;
    readonly avgVehicleSpend: string;
    readonly avgPetrolSpend: string;
  }>;
  readonly vehicleEntries: ReadonlyArray<{
    readonly id: string;
    readonly iconKind: "fuel" | "maintenance" | "expenses" | "documents";
    readonly title: string;
    readonly meta: string;
    readonly value: string;
  }>;
}

export interface LandingVehiclesAnalyticsSceneData {
  readonly vehicles: ReadonlyArray<LandingVehicleExample>;
  readonly vehiclePhotoSrc: string;
  readonly vehiclePhotoAlt: string;
  readonly vehicleName: string;
  readonly vehicleDetail: string;
  readonly serviceBadge: string;
  readonly frequencyPromptLabel: string;
  readonly frequencyOptions: LandingVehicleExample["frequencyOptions"];
  readonly vehicleEntries: LandingVehicleExample["vehicleEntries"];
}

export interface LandingTrustConfig {
  readonly id: string;
  readonly enabled: boolean;
  readonly theme: LandingSurfaceTheme;
  readonly eyebrow: string;
  readonly headline: string;
  readonly copy: string;
  readonly privacyToggleLabel: string;
  readonly privacyToggleDescription: string;
  readonly safeToSpendSample: string;
  readonly bankBalanceSample: string;
  readonly mcpHeading: string;
  readonly mcpOptions: ReadonlyArray<{
    readonly id: "read" | "write";
    readonly label: string;
    readonly summary: string;
  }>;
  readonly securityControls: ReadonlyArray<{
    readonly id: "two-factor" | "export" | "notifications";
    readonly title: string;
    readonly description: string;
  }>;
}

export interface LandingFaqItem {
  readonly id: string;
  readonly question: string;
  readonly answer: string;
}

export interface LandingFaqConfig {
  readonly id: string;
  readonly enabled: boolean;
  readonly theme: LandingSurfaceTheme;
  readonly eyebrow: string;
  readonly headline: string;
  readonly items: ReadonlyArray<LandingFaqItem>;
}

export interface LandingClosingCtaConfig {
  readonly id: string;
  readonly theme: LandingSurfaceTheme;
  readonly eyebrow: string;
  readonly headline: string;
  readonly copy: string;
  readonly primaryCta: LandingLink;
  readonly secondaryCta: LandingLink;
}

export interface LandingFooterConfig {
  readonly brandName: string;
  readonly tagline: string;
  readonly contactHeading: string;
  readonly emailAddress: string;
  readonly emailHref: string;
  readonly linkedInLabel: string;
  readonly linkedInHref: string;
  readonly linkedInLogoSrc: string;
  readonly linkedInLogoAlt: string;
  readonly legalHeading: string;
  readonly copyrightNotice: string;
  readonly designerCreditPrefix: string;
  readonly designerCreditLabel: string;
  readonly designerCreditHref: string;
  readonly legalLinks: ReadonlyArray<LandingLink>;
}

export interface LandingContentConfig {
  readonly brandName: string;
  readonly metadata: {
    readonly title: string;
    readonly description: string;
  };
  readonly header: {
    readonly signInCta: LandingLink;
    readonly primaryCta: LandingLink;
  };
  readonly hero: LandingHeroConfig;
  readonly storySections: ReadonlyArray<LandingStorySection>;
  readonly keepCurrentScene: LandingKeepCurrentSceneData;
  readonly upcomingScene: LandingUpcomingSceneData;
  readonly budgetsGoalsPlansScene: LandingBudgetsGoalsPlansSceneData;
  readonly spensaMcpScene: LandingSpensaMcpSceneData;
  readonly vehiclesAnalyticsScene: LandingVehiclesAnalyticsSceneData;
  readonly trust: LandingTrustConfig;
  readonly faq: LandingFaqConfig;
  readonly closingCta: LandingClosingCtaConfig;
  readonly footer: LandingFooterConfig;
}

export function formatInr(amount: number): string {
  return `₹${amount.toLocaleString("en-IN")}`;
}

export const landingContent: LandingContentConfig = {
  brandName: "Spenmate",
  metadata: {
    title: "Spenmate | Know what is safe to spend after your plans",
    description:
      "Bring tracked accounts, upcoming payments, goals, and reviewed transactions into one view so you see what remains safe to spend.",
  },
  header: {
    signInCta: { label: "Login", href: "/login" },
    primaryCta: { label: "Create your account", href: "/signup" },
  },
  hero: {
    eyebrow: "Safe-to-Spend planning",
    headline: "Know what’s safe to spend after your plans.",
    supportingCopy:
      "Spenmate brings tracked bank and cash balances together with planned obligations so you see what remains free today, separate from credit limits and investments.",
    primaryCta: { label: "Create your account", href: "/signup" },
    secondaryCta: { label: "Login", href: "/login" },
    scene: {
      safeToSpendLabel: "Safe to spend",
      ownedPills: [
        { id: "bank", label: "Bank ₹78,500" },
        { id: "cash", label: "Cash ₹4,500" },
      ],
      ownedCashAmount: 83000,
      reservedAmount: 53000,
      optionalSpendToggleLabel: "Check a ₹4,000 dinner plan",
      optionalSpendAmount: 4000,
      separateItems: [
        { id: "separate", text: "Separate from cash" },
        { id: "credit", text: "Credit card limit ₹60,000" },
        { id: "investments", text: "Investments ₹1,92,000" },
      ],
      items: [
        {
          id: "rent-0",
          iconKind: "rent",
          label: "House rent",
          dueDate: "May 1",
          amount: "−₹28,000",
        },
        {
          id: "ins-0",
          iconKind: "insurance",
          label: "Health insurance",
          dueDate: "May 4",
          amount: "−₹7,500",
        },
        {
          id: "brand-0",
          iconKind: "netflix",
          label: "Netflix",
          dueDate: "May 8",
          amount: "−₹500",
          logoSrc: "/images/merchants/netflix.svg",
          logoAlt: "Netflix mark",
        },
        {
          id: "card-0",
          iconKind: "card",
          label: "HDFC Regalia Gold",
          dueDate: "May 10",
          amount: "−₹8,500",
          logoSrc: "/images/merchants/hdfc-bank.svg",
          logoAlt: "HDFC Bank mark",
        },
        {
          id: "goal-0",
          iconKind: "goal",
          label: "Emergency goal reserve",
          dueDate: "Monthly",
          amount: "−₹8,500",
        },
      ],
      rotatingSets: [
        [
          {
            id: "rent-0",
            iconKind: "rent",
            label: "House rent",
            dueDate: "May 1",
            amount: "−₹28,000",
          },
          {
            id: "ins-0",
            iconKind: "insurance",
            label: "Health insurance",
            dueDate: "May 4",
            amount: "−₹7,500",
          },
          {
            id: "brand-0",
            iconKind: "netflix",
            label: "Netflix",
            dueDate: "May 8",
            amount: "−₹500",
            logoSrc: "/images/merchants/netflix.svg",
            logoAlt: "Netflix mark",
          },
          {
            id: "card-0",
            iconKind: "card",
            label: "HDFC Regalia Gold",
            dueDate: "May 10",
            amount: "−₹8,500",
            logoSrc: "/images/merchants/hdfc-bank.svg",
            logoAlt: "HDFC Bank mark",
          },
          {
            id: "goal-0",
            iconKind: "goal",
            label: "Emergency goal reserve",
            dueDate: "Monthly",
            amount: "−₹8,500",
          },
        ],
        [
          {
            id: "rent-1",
            iconKind: "rent",
            label: "Shared flat rent",
            dueDate: "May 2",
            amount: "−₹24,000",
          },
          {
            id: "ins-1",
            iconKind: "insurance",
            label: "Term life insurance",
            dueDate: "May 5",
            amount: "−₹9,500",
          },
          {
            id: "brand-1",
            iconKind: "groceries",
            label: "Swiggy dinner",
            dueDate: "May 7",
            amount: "−₹650",
            logoSrc: "/images/merchants/swiggy.svg",
            logoAlt: "Swiggy mark",
          },
          {
            id: "card-1",
            iconKind: "card",
            label: "IDFC FIRST Wealth",
            dueDate: "May 12",
            amount: "−₹10,350",
            logoSrc: "/images/merchants/idfc-bank.png",
            logoAlt: "IDFC FIRST Bank mark",
          },
          {
            id: "goal-1",
            iconKind: "goal",
            label: "Digital Gold reserve",
            dueDate: "Monthly",
            amount: "−₹8,500",
          },
        ],
        [
          {
            id: "rent-2",
            iconKind: "rent",
            label: "Parents home support",
            dueDate: "May 3",
            amount: "−₹25,000",
          },
          {
            id: "ins-2",
            iconKind: "insurance",
            label: "Car insurance",
            dueDate: "May 6",
            amount: "−₹8,200",
          },
          {
            id: "brand-2",
            iconKind: "movie",
            label: "BookMyShow",
            dueDate: "May 9",
            amount: "−₹800",
            logoSrc: "/images/merchants/bookmyshow.svg",
            logoAlt: "BookMyShow mark",
          },
          {
            id: "card-2",
            iconKind: "card",
            label: "ICICI Sapphiro Card",
            dueDate: "May 14",
            amount: "−₹9,500",
            logoSrc: "/images/merchants/icici-bank.svg",
            logoAlt: "ICICI Bank mark",
          },
          {
            id: "goal-2",
            iconKind: "goal",
            label: "24K Gold SIP reserve",
            dueDate: "Monthly",
            amount: "−₹9,500",
          },
        ],
        [
          {
            id: "rent-3",
            iconKind: "rent",
            label: "Flat lease & society",
            dueDate: "May 1",
            amount: "−₹26,000",
          },
          {
            id: "ins-3",
            iconKind: "insurance",
            label: "Family medical cover",
            dueDate: "May 7",
            amount: "−₹7,250",
          },
          {
            id: "brand-3",
            iconKind: "shopping",
            label: "Flipkart order",
            dueDate: "May 11",
            amount: "−₹1,250",
            logoSrc: "/images/merchants/flipkart.png",
            logoAlt: "Flipkart mark",
          },
          {
            id: "card-3",
            iconKind: "card",
            label: "Axis Atlas Card",
            dueDate: "May 15",
            amount: "−₹11,000",
            logoSrc: "/images/merchants/axis-bank.svg",
            logoAlt: "Axis Bank mark",
          },
          {
            id: "goal-3",
            iconKind: "goal",
            label: "Goa trip goal",
            dueDate: "Monthly",
            amount: "−₹7,500",
          },
        ],
        [
          {
            id: "rent-4",
            iconKind: "rent",
            label: "Housing & utilities",
            dueDate: "May 4",
            amount: "−₹27,000",
          },
          {
            id: "ins-4",
            iconKind: "insurance",
            label: "Two-wheeler cover",
            dueDate: "May 8",
            amount: "−₹6,400",
          },
          {
            id: "brand-4",
            iconKind: "groceries",
            label: "Blinkit groceries",
            dueDate: "May 10",
            amount: "−₹600",
            logoSrc: "/images/merchants/blinkit.svg",
            logoAlt: "Blinkit mark",
          },
          {
            id: "card-4",
            iconKind: "card",
            label: "HDFC Diners Card",
            dueDate: "May 13",
            amount: "−₹10,000",
            logoSrc: "/images/merchants/hdfc-bank.svg",
            logoAlt: "HDFC Bank mark",
          },
          {
            id: "goal-4",
            iconKind: "goal",
            label: "Emergency gold reserve",
            dueDate: "Monthly",
            amount: "−₹9,000",
          },
        ],
        [
          {
            id: "rent-5",
            iconKind: "rent",
            label: "Apartment lease",
            dueDate: "May 2",
            amount: "−₹25,500",
          },
          {
            id: "ins-5",
            iconKind: "insurance",
            label: "Term shield policy",
            dueDate: "May 6",
            amount: "−₹7,500",
          },
          {
            id: "brand-5",
            iconKind: "shopping",
            label: "Amazon order",
            dueDate: "May 12",
            amount: "−₹1,500",
            logoSrc: "/images/merchants/amazon.svg",
            logoAlt: "Amazon mark",
          },
          {
            id: "card-5",
            iconKind: "card",
            label: "IDFC FIRST Select",
            dueDate: "May 16",
            amount: "−₹9,500",
            logoSrc: "/images/merchants/idfc-bank.png",
            logoAlt: "IDFC FIRST Bank mark",
          },
          {
            id: "goal-5",
            iconKind: "goal",
            label: "Rainy day reserve",
            dueDate: "Monthly",
            amount: "−₹9,000",
          },
        ],
        [
          {
            id: "rent-6",
            iconKind: "rent",
            label: "Studio rent",
            dueDate: "May 1",
            amount: "−₹26,500",
          },
          {
            id: "ins-6",
            iconKind: "insurance",
            label: "Critical illness cover",
            dueDate: "May 5",
            amount: "−₹8,000",
          },
          {
            id: "brand-6",
            iconKind: "groceries",
            label: "Zomato order",
            dueDate: "May 9",
            amount: "−₹550",
            logoSrc: "/images/merchants/zomato.svg",
            logoAlt: "Zomato mark",
          },
          {
            id: "card-6",
            iconKind: "card",
            label: "HDFC Regalia Gold",
            dueDate: "May 11",
            amount: "−₹9,950",
            logoSrc: "/images/merchants/hdfc-bank.svg",
            logoAlt: "HDFC Bank mark",
          },
          {
            id: "goal-6",
            iconKind: "goal",
            label: "Gold fund reserve",
            dueDate: "Monthly",
            amount: "−₹8,000",
          },
        ],
      ],
    },
  },
  storySections: [
    {
      id: "keep-current",
      enabled: true,
      theme: "alt",
      layout: "centered-wide",
      eyebrow: "Keep your picture current",
      headline: "All your accounts and transactions in one clear view.",
      copy: "Track bank, cash, credit card, and investment accounts, enter income or expenses manually, upload CSV or PDF statements, extract receipt photos in Spensa, or review bank and card alerts from Gmail, once email sync is available, before anything is added.",
      sceneType: "keep-current",
    },
    {
      id: "plan-payments",
      enabled: true,
      theme: "light",
      layout: "centered-wide",
      eyebrow: "Plan upcoming payments",
      headline: "Know what is due and what you have set aside.",
      copy: "Plan single, monthly, quarterly, half-yearly, and yearly commitments alongside card due dates. Save monthly toward bigger bills and track reserve progress on your account without moving money.",
      sceneType: "upcoming",
    },
    {
      id: "budgets-and-goals",
      enabled: true,
      theme: "alt",
      layout: "split-visual-left",
      eyebrow: "Set budgets and goals",
      headline: "Manage multiple budgets, round-up Smart Save, and goals.",
      copy: "Set spending limits across categories, reserve virtual round-ups from your spend range with Smart Save, guide goals with reminders, or organize trips in Financial Plans.",
      sceneType: "budgets-goals-plans",
    },
    {
      id: "ask-spensa",
      enabled: true,
      theme: "dark",
      layout: "split-copy-left",
      eyebrow: "Ask Spensa and confirm",
      headline: "Ask about your money. Review every change.",
      copy: "Use your own Claude, ChatGPT, or Gemini API key with Spensa AI or connect scoped MCP tools. Every create, update, or delete proposal waits for your confirmation.",
      sceneType: "spensa-mcp",
    },
    {
      id: "more-organized",
      enabled: true,
      theme: "alt",
      layout: "split-visual-left",
      eyebrow: "Vehicles and fuel analytics",
      headline: "Track vehicle mileage, monthly fuel spend, and service receipts.",
      copy: "Add photos for your bike, car, or other vehicles, calculate km/L mileage and average monthly fuel and vehicle spend from fill-up cadence, and keep service receipts organized.",
      sceneType: "vehicles-analytics",
    },
  ],
  keepCurrentScene: {
    accounts: [
      {
        type: "Bank",
        name: "HDFC Bank",
        amount: "₹78,500",
        logoSrc: "/images/merchants/hdfc-bank.svg",
        logoAlt: "HDFC Bank mark",
      },
      { type: "Cash", name: "Cash wallet", amount: "₹4,500" },
      {
        type: "Credit Card",
        name: "IDFC FIRST Wealth",
        amount: "₹60,000 limit",
        logoSrc: "/images/merchants/idfc-bank.png",
        logoAlt: "IDFC FIRST Bank mark",
      },
      { type: "Investment", name: "Index & funds", amount: "₹1,92,000" },
    ],
    tabs: [
      { id: "activity", label: "All activity" },
      { id: "statement", label: "Statement import" },
      { id: "receipt", label: "Receipt review" },
      { id: "gmail", label: "Gmail alerts" },
    ],
    activityRows: [
      {
        id: "act-payout",
        merchant: "Client retainer credit",
        meta: "Apr 30 · Income · HDFC Bank",
        kind: "income",
        amount: "+₹42,600",
        logoSrc: "/images/merchants/hdfc-bank.svg",
        logoAlt: "HDFC Bank mark",
      },
      {
        id: "act-swiggy",
        merchant: "Swiggy",
        meta: "Apr 26 · Dining · HDFC Bank",
        kind: "expense",
        amount: "−₹480",
        logoSrc: "/images/merchants/swiggy.svg",
        logoAlt: "Swiggy mark",
      },
      {
        id: "act-coffee",
        merchant: "Third Wave Coffee",
        meta: "Apr 25 · Dining · Cash wallet",
        kind: "expense",
        amount: "−₹350",
        iconKind: "coffee",
      },
      {
        id: "act-airtel",
        merchant: "Airtel",
        meta: "Apr 22 · Utilities · IDFC FIRST Wealth",
        kind: "expense",
        amount: "−₹799",
        logoSrc: "/images/merchants/airtel.svg",
        logoAlt: "Airtel mark",
      },
    ],
    activityRowSets: [
      [
        {
          id: "act-payout",
          merchant: "Client retainer credit",
          meta: "Apr 30 · Income · HDFC Bank",
          kind: "income",
          amount: "+₹42,600",
          logoSrc: "/images/merchants/hdfc-bank.svg",
          logoAlt: "HDFC Bank mark",
        },
        {
          id: "act-swiggy",
          merchant: "Swiggy",
          meta: "Apr 26 · Dining · HDFC Bank",
          kind: "expense",
          amount: "−₹480",
          logoSrc: "/images/merchants/swiggy.svg",
          logoAlt: "Swiggy mark",
        },
        {
          id: "act-coffee",
          merchant: "Third Wave Coffee",
          meta: "Apr 25 · Dining · Cash wallet",
          kind: "expense",
          amount: "−₹350",
          iconKind: "coffee",
        },
        {
          id: "act-airtel",
          merchant: "Airtel",
          meta: "Apr 22 · Utilities · IDFC FIRST Wealth",
          kind: "expense",
          amount: "−₹799",
          logoSrc: "/images/merchants/airtel.svg",
          logoAlt: "Airtel mark",
        },
      ],
      [
        {
          id: "act-blinkit",
          merchant: "Blinkit",
          meta: "Apr 28 · Groceries · HDFC Bank",
          kind: "expense",
          amount: "−₹645",
          logoSrc: "/images/merchants/blinkit.svg",
          logoAlt: "Blinkit mark",
        },
        {
          id: "act-flipkart",
          merchant: "Flipkart",
          meta: "Apr 27 · Shopping · IDFC FIRST Wealth",
          kind: "expense",
          amount: "−₹2,499",
          logoSrc: "/images/merchants/flipkart.png",
          logoAlt: "Flipkart mark",
        },
        {
          id: "act-uber",
          merchant: "Uber",
          meta: "Apr 24 · Transport · Cash wallet",
          kind: "expense",
          amount: "−₹310",
          logoSrc: "/images/merchants/uber.svg",
          logoAlt: "Uber mark",
        },
        {
          id: "act-bookmyshow",
          merchant: "BookMyShow",
          meta: "Apr 21 · Entertainment · HDFC Regalia Gold",
          kind: "expense",
          amount: "−₹780",
          logoSrc: "/images/merchants/bookmyshow.svg",
          logoAlt: "BookMyShow mark",
        },
      ],
      [
        {
          id: "act-refund",
          merchant: "Flight refund credit",
          meta: "Apr 29 · Travel refund · ICICI Sapphiro Card",
          kind: "income",
          amount: "+₹6,450",
          logoSrc: "/images/merchants/icici-bank.svg",
          logoAlt: "ICICI Bank mark",
        },
        {
          id: "act-zomato",
          merchant: "Zomato",
          meta: "Apr 25 · Dining · HDFC Bank",
          kind: "expense",
          amount: "−₹540",
          logoSrc: "/images/merchants/zomato.svg",
          logoAlt: "Zomato mark",
        },
        {
          id: "act-amazon",
          merchant: "Amazon",
          meta: "Apr 23 · Shopping · Axis Atlas Card",
          kind: "expense",
          amount: "−₹1,890",
          logoSrc: "/images/merchants/amazon.svg",
          logoAlt: "Amazon mark",
        },
        {
          id: "act-netflix",
          merchant: "Netflix",
          meta: "Apr 19 · Subscriptions · IDFC FIRST Wealth",
          kind: "expense",
          amount: "−₹500",
          logoSrc: "/images/merchants/netflix.svg",
          logoAlt: "Netflix mark",
        },
      ],
      [
        {
          id: "act-dividend",
          merchant: "Quarterly dividend",
          meta: "Apr 28 · Investment income · Index & funds",
          kind: "income",
          amount: "+₹3,250",
        },
        {
          id: "act-fuel",
          merchant: "IndianOil Fuel",
          meta: "Apr 24 · Fuel · HDFC Bank",
          kind: "expense",
          amount: "−₹1,500",
          iconKind: "fuel",
        },
        {
          id: "act-notion",
          merchant: "Notion Plus",
          meta: "Apr 20 · Productivity · HDFC Regalia Gold",
          kind: "expense",
          amount: "−₹800",
          logoSrc: "/images/merchants/notion.svg",
          logoAlt: "Notion mark",
        },
        {
          id: "act-spotify",
          merchant: "Spotify Duo",
          meta: "Apr 18 · Music · HDFC Bank",
          kind: "expense",
          amount: "−₹179",
          logoSrc: "/images/merchants/spotify.svg",
          logoAlt: "Spotify mark",
        },
      ],
    ],
    statementSteps: [
      "1. Upload CSV or PDF",
      "2. Spensa analyzes statement",
      "3. Add as transactions",
    ],
    statementFileLabel: "april-bank-statement.pdf",
    statementTargetAccount: "HDFC Bank",
    statementCompletedHeading: "Bank statement import completed",
    statementCompletedDetail:
      "Spensa analyzed april-bank-statement.pdf and added 3 reviewed transactions to HDFC Bank.",
    statementAnalyzingHeading: "Spensa is analyzing your statement...",
    statementAnalyzingDetail:
      "Extracting merchants, dates, and amounts from april-bank-statement.pdf before adding transactions.",
    statementAnalyzingChecklist: [
      "Uploaded april-bank-statement.pdf",
      "Spensa is analyzing merchants, dates, and amounts...",
      "Next: adding reviewed rows as transactions in HDFC Bank",
    ],
    statementAddingHeading: "Adding as transactions to HDFC Bank...",
    statementAddingDetail:
      "Creating 3 reviewed transactions from april-bank-statement.pdf inside HDFC Bank.",
    statementAddingChecklist: [
      "Uploaded april-bank-statement.pdf",
      "Spensa extracted 3 transactions",
      "Saving 3 reviewed entries to HDFC Bank...",
    ],
    statementRows: [
      {
        id: "st-zomato",
        merchant: "Zomato",
        dateLabel: "Apr 25",
        category: "Dining",
        amount: "₹640",
        defaultStatus: "Pending",
        logoSrc: "/images/merchants/zomato.svg",
        logoAlt: "Zomato mark",
      },
      {
        id: "st-amazon",
        merchant: "Amazon",
        dateLabel: "Apr 24",
        category: "Shopping",
        amount: "₹1,850",
        defaultStatus: "Accepted",
        logoSrc: "/images/merchants/amazon.svg",
        logoAlt: "Amazon mark",
      },
      {
        id: "st-uber",
        merchant: "Uber",
        dateLabel: "Apr 21",
        category: "Transport",
        amount: "₹420",
        defaultStatus: "Pending",
        logoSrc: "/images/merchants/uber.svg",
        logoAlt: "Uber mark",
      },
    ],
    receiptHeaderLabel: "Send receipts via Spensa AI using your own AI provider",
    receiptProviderPills: [
      {
        id: "claude",
        label: "Claude",
        logoSrc: "/images/providers/claude.svg",
        logoAlt: "Claude logo",
      },
      {
        id: "chatgpt",
        label: "ChatGPT",
        logoSrc: "/images/providers/chatgpt.svg",
        logoAlt: "ChatGPT logo",
      },
      {
        id: "gemini",
        label: "Gemini",
        logoSrc: "/images/providers/gemini.svg",
        logoAlt: "Gemini logo",
      },
    ],
    receiptExamples: [
      {
        id: "cafe",
        tabLabel: "Cafe receipt",
        fileName: "cafe-receipt.jpg",
        fileSummary: "THIRD WAVE COFFEE · Apr 25 · Total ₹350",
        userPrompt: "Log this coffee receipt from my Cash wallet.",
        assistantReply:
          "I read Third Wave Coffee (₹350 on Apr 25) from your receipt image. Review the draft below and confirm to save it.",
        proposalTitle: "Proposed expense",
        proposalDetail: "Add ₹350 at Third Wave Coffee · Cash wallet",
        confirmButtonLabel: "Confirm receipt",
        confirmedBadgeLabel: "Saved to Cash wallet",
        fields: [
          { label: "Merchant", value: "Third Wave Coffee" },
          { label: "Amount", value: "₹350" },
          { label: "Date", value: "Apr 25" },
          { label: "Account", value: "Cash wallet" },
        ],
      },
      {
        id: "zepto",
        tabLabel: "Zepto invoice",
        fileName: "zepto-invoice.pdf",
        fileSummary: "ZEPTO · Apr 26 · 3 items · Total ₹685",
        userPrompt: "Extract all line items from this Zepto invoice into HDFC Bank.",
        assistantReply:
          "I captured all 3 line items totaling ₹685 from your Zepto invoice. Review the breakdown and confirm to add them.",
        proposalTitle: "Proposed invoice capture",
        proposalDetail: "Add 3 items from Zepto · ₹685 · HDFC Bank",
        confirmButtonLabel: "Confirm invoice",
        confirmedBadgeLabel: "Saved 3 items to HDFC Bank",
        fields: [
          { label: "Merchant", value: "Zepto" },
          { label: "Total", value: "₹685" },
          { label: "Date", value: "Apr 26" },
          { label: "Account", value: "HDFC Bank" },
        ],
        lineItems: [
          { label: "Organic Milk (1L)", amount: "₹85" },
          { label: "Cold Brew & Snacks", amount: "₹340" },
          { label: "Fresh Vegetables & Fruit", amount: "₹260" },
        ],
      },
    ],
    gmailLogoSrc: "/images/providers/gmail.svg",
    gmailLogoAlt: "Gmail icon",
    gmailSyncBadge: "Coming soon",
    gmailHeading: "Gmail alerts, soon staged for review",
    gmailSubtext:
      "When email sync launches, Spenmate will match bank and card alerts and stage them for your review. Nothing is added until you confirm.",
    gmailRows: [
      {
        id: "gm-swiggy",
        merchant: "Swiggy",
        emailSummary: "Card alert · ₹480 spent at Swiggy",
        dateLabel: "Apr 26",
        accountLabel: "IDFC FIRST Wealth",
        categoryLabel: "Dining",
        amount: "₹480",
        logoSrc: "/images/merchants/swiggy.svg",
        logoAlt: "Swiggy mark",
      },
      {
        id: "gm-uber",
        merchant: "Uber",
        emailSummary: "Ride receipt · ₹320 paid via UPI",
        dateLabel: "Apr 22",
        accountLabel: "HDFC Bank",
        categoryLabel: "Transport",
        amount: "₹320",
        logoSrc: "/images/merchants/uber.svg",
        logoAlt: "Uber mark",
      },
      {
        id: "gm-airtel",
        merchant: "Airtel",
        emailSummary: "Bill alert · ₹799 Airtel Fiber payment",
        dateLabel: "Apr 20",
        accountLabel: "HDFC Regalia Gold",
        categoryLabel: "Utilities",
        amount: "₹799",
        logoSrc: "/images/merchants/airtel.svg",
        logoAlt: "Airtel mark",
      },
      {
        id: "gm-spotify",
        merchant: "Spotify",
        emailSummary: "Payment alert · ₹119 subscription charge",
        dateLabel: "Apr 18",
        accountLabel: "HDFC Bank",
        categoryLabel: "Subscriptions",
        amount: "₹119",
        logoSrc: "/images/merchants/spotify.svg",
        logoAlt: "Spotify mark",
      },
    ],
  },
  upcomingScene: {
    items: [
      {
        id: "up-rent",
        title: "House rent",
        dueDate: "May 1",
        schedule: "Monthly",
        accountNote: "Protected on HDFC Bank",
        amount: "₹28,000",
        iconKind: "rent",
      },
      {
        id: "up-ins",
        title: "Health insurance",
        dueDate: "May 4",
        schedule: "Quarterly · Saving ₹2,500 / mo",
        accountNote: "Logical reserve on HDFC Bank",
        amount: "₹7,500",
        iconKind: "insurance",
        reserveProgress: {
          reservedLabel: "₹5,000 of ₹7,500 reserved",
          percent: 67,
        },
      },
      {
        id: "up-card",
        title: "HDFC Regalia Gold",
        dueDate: "May 10",
        schedule: "Planned card payment",
        accountNote: "₹60,000 limit kept separate",
        amount: "₹8,500",
        iconKind: "card",
        logoSrc: "/images/merchants/hdfc-bank.svg",
        logoAlt: "HDFC Bank mark",
      },
      {
        id: "up-motor",
        title: "Car insurance renewal",
        dueDate: "Aug 18",
        schedule: "Yearly · Saving ₹1,500 / mo",
        accountNote: "Logical reserve on HDFC Bank",
        amount: "₹18,000",
        iconKind: "insurance",
        reserveProgress: {
          reservedLabel: "₹13,500 of ₹18,000 reserved",
          percent: 75,
        },
      },
      {
        id: "up-airtel",
        title: "Airtel Black",
        dueDate: "May 12",
        schedule: "Monthly · Fiber + postpaid",
        accountNote: "Protected on HDFC Bank",
        amount: "₹1,299",
        logoSrc: "/images/merchants/airtel.svg",
        logoAlt: "Airtel mark",
      },
      {
        id: "up-society",
        title: "Society maintenance",
        dueDate: "Jul 1",
        schedule: "Half-yearly · Saving ₹3,000 / mo",
        accountNote: "Logical reserve on HDFC Bank",
        amount: "₹18,000",
        iconKind: "rent",
        reserveProgress: {
          reservedLabel: "₹12,000 of ₹18,000 reserved",
          percent: 67,
        },
      },
      {
        id: "up-appliance",
        title: "Home appliance service",
        dueDate: "Jun 15",
        schedule: "One time · Saving ₹2,500 / mo",
        accountNote: "Single commitment · HDFC Bank",
        amount: "₹7,500",
        iconKind: "utility",
        reserveProgress: {
          reservedLabel: "₹5,000 of ₹7,500 reserved",
          percent: 67,
        },
      },
      {
        id: "up-spotify",
        title: "Spotify Duo",
        dueDate: "May 15",
        schedule: "Monthly",
        accountNote: "Protected on HDFC Bank",
        amount: "₹179",
        logoSrc: "/images/merchants/spotify.svg",
        logoAlt: "Spotify mark",
      },
      {
        id: "up-term-ins",
        title: "Term life policy",
        dueDate: "Sep 10",
        schedule: "Half-yearly · Saving ₹2,000 / mo",
        accountNote: "Logical reserve on HDFC Bank",
        amount: "₹12,000",
        iconKind: "insurance",
        reserveProgress: {
          reservedLabel: "₹6,000 of ₹12,000 reserved",
          percent: 50,
        },
      },
      {
        id: "up-netflix",
        title: "Netflix",
        dueDate: "May 8",
        schedule: "Monthly",
        accountNote: "Protected on HDFC Bank",
        amount: "₹500",
        logoSrc: "/images/merchants/netflix.svg",
        logoAlt: "Netflix mark",
      },
      {
        id: "up-tuition",
        title: "Tuition installment",
        dueDate: "Aug 5",
        schedule: "Quarterly · Saving ₹6,000 / mo",
        accountNote: "Logical reserve on HDFC Bank",
        amount: "₹18,000",
        iconKind: "rent",
        reserveProgress: {
          reservedLabel: "₹12,000 of ₹18,000 reserved",
          percent: 67,
        },
      },
      {
        id: "up-electricity",
        title: "Electricity bill",
        dueDate: "May 14",
        schedule: "Monthly · BESCOM",
        accountNote: "Upcoming utility bill",
        amount: "₹2,450",
        iconKind: "utility",
      },
      {
        id: "up-fitness",
        title: "Fitness club",
        dueDate: "Jun 25",
        schedule: "Quarterly · Saving ₹1,500 / mo",
        accountNote: "Logical reserve on HDFC Bank",
        amount: "₹4,500",
        iconKind: "fitness",
        reserveProgress: {
          reservedLabel: "₹3,000 of ₹4,500 reserved",
          percent: 67,
        },
      },
      {
        id: "up-passport",
        title: "Passport & travel pass",
        dueDate: "Jul 20",
        schedule: "One time · Saving ₹2,000 / mo",
        accountNote: "Single commitment · HDFC Bank",
        amount: "₹6,000",
        iconKind: "utility",
        reserveProgress: {
          reservedLabel: "₹4,000 of ₹6,000 reserved",
          percent: 67,
        },
      },
      {
        id: "up-amazon",
        title: "Amazon Prime",
        dueDate: "May 27",
        schedule: "Yearly · Saving ₹125 / mo",
        accountNote: "Yearly reserve on HDFC Bank",
        amount: "₹1,499",
        logoSrc: "/images/merchants/amazon.svg",
        logoAlt: "Amazon mark",
        reserveProgress: {
          reservedLabel: "₹1,374 of ₹1,499 reserved",
          percent: 92,
        },
      },
      {
        id: "up-icloud",
        title: "iCloud+ 200GB",
        dueDate: "May 24",
        schedule: "Monthly storage",
        accountNote: "IDFC FIRST Wealth",
        amount: "₹219",
        logoSrc: "/images/merchants/icloud.svg",
        logoAlt: "iCloud mark",
      },
    ],
  },
  budgetsGoalsPlansScene: {
    tabs: [
      { id: "budgets", label: "Budgets" },
      { id: "goals", label: "Goals" },
      { id: "smart-save", label: "Smart Save" },
      { id: "plans", label: "Financial Plans" },
    ],
    budgetsList: [
      {
        id: "b-groceries",
        category: "Groceries",
        iconKind: "groceries",
        spent: "₹9,600",
        remaining: "₹2,400 left",
        limit: "₹12,000",
        percent: 80,
        alertBadge: "80% alert sent",
      },
      {
        id: "b-dining",
        category: "Dining",
        iconKind: "dining",
        spent: "₹2,200",
        remaining: "₹1,800 left",
        limit: "₹4,000",
        percent: 55,
      },
      {
        id: "b-transport",
        category: "Transport",
        iconKind: "transport",
        spent: "₹1,800",
        remaining: "₹1,200 left",
        limit: "₹3,000",
        percent: 60,
      },
      {
        id: "b-utilities",
        category: "Utilities",
        iconKind: "utilities",
        spent: "₹3,200",
        remaining: "₹800 left",
        limit: "₹4,000",
        percent: 80,
        alertBadge: "80% alert sent",
      },
      {
        id: "b-shopping",
        category: "Shopping",
        iconKind: "shopping",
        spent: "₹3,600",
        remaining: "₹4,400 left",
        limit: "₹8,000",
        percent: 45,
      },
      {
        id: "b-subscriptions",
        category: "Subscriptions",
        iconKind: "subscriptions",
        spent: "₹1,100",
        remaining: "₹900 left",
        limit: "₹2,000",
        percent: 55,
      },
      {
        id: "b-health",
        category: "Health",
        iconKind: "health",
        spent: "₹1,500",
        remaining: "₹1,500 left",
        limit: "₹3,000",
        percent: 50,
      },
      {
        id: "b-entertainment",
        category: "Entertainment",
        iconKind: "entertainment",
        spent: "₹1,700",
        remaining: "₹300 left",
        limit: "₹2,000",
        percent: 85,
        alertBadge: "85% alert sent",
      },
      {
        id: "b-travel",
        category: "Travel",
        iconKind: "travel",
        spent: "₹3,500",
        remaining: "₹6,500 left",
        limit: "₹10,000",
        percent: 35,
      },
    ],
    budgetAlertNote:
      "Track separate category limits together. Threshold alerts deliver in-app, and via Telegram, Slack, or Email when configured.",
    goalName: "Emergency fund",
    goalTarget: "Target ₹2,00,000",
    currentGoalSaved: 112000,
    baseSafeToSpend: 30000,
    extraReserveAmount: 4000,
    goalReminderNote:
      "Contribution plans act as reminders and logical reserves, not automatic bank transfers.",
    smartSaveExamples: [
      {
        id: "example-987",
        label: "Try ₹987 purchase",
        spent: "₹987",
        roundedTo: "₹1,000",
        savedAmount: "+₹13",
        rangeLabel: "₹100–₹999 range · Round to ₹1,000",
      },
      {
        id: "example-350",
        label: "Try ₹350 coffee",
        spent: "₹350",
        roundedTo: "₹400",
        savedAmount: "+₹50",
        rangeLabel: "₹100–₹999 range · Round to ₹100",
      },
    ],
    smartSaveTiers: [
      { range: "₹100 – ₹999 spend", rule: "Rounds up to configured target (e.g. ₹987 → ₹1,000)" },
      { range: "₹1,000+ spend", rule: "Custom round-up step + optional fixed or % reserve" },
    ],
    smartSaveNote:
      "Smart Save reserves the rounded difference inside your chosen account ledger without transferring bank money.",
    planPhotoSrc: "/images/goa-trip.jpg",
    planPhotoAlt: "Goa beach trip",
    planTitle: "Goa family trip",
    planDates: "Oct 12 to Oct 16 · Active plan",
    planTotal: "₹36,000 estimated",
    planItems: [
      {
        id: "p-flights",
        iconKind: "flights",
        item: "Flights",
        category: "Travel",
        estimate: "₹14,000",
      },
      {
        id: "p-stay",
        iconKind: "stay",
        item: "Stay",
        category: "Lodging",
        estimate: "₹16,000",
      },
      {
        id: "p-meals",
        iconKind: "meals",
        item: "Meals",
        category: "Dining",
        estimate: "₹4,000",
      },
      {
        id: "p-cabs",
        iconKind: "cabs",
        item: "Cabs",
        category: "Transport",
        estimate: "₹2,000",
      },
    ],
  },
  spensaMcpScene: {
    assistantLogoSrc: "/images/spensa-wordmark.svg",
    assistantName: "Spensa AI",
    providers: [
      {
        id: "claude",
        label: "Claude",
        logoSrc: "/images/providers/claude.svg",
        logoAlt: "Claude icon",
      },
      {
        id: "chatgpt",
        label: "ChatGPT",
        logoSrc: "/images/providers/chatgpt.svg",
        logoAlt: "ChatGPT icon",
      },
      {
        id: "gemini",
        label: "Gemini",
        logoSrc: "/images/providers/gemini.svg",
        logoAlt: "Gemini icon",
      },
      {
        id: "mcp",
        label: "MCP tools",
        logoSrc: "/images/providers/mcp.svg",
        logoAlt: "MCP icon",
      },
    ],
    userQuestion: "How much have I spent on coffee this month?",
    assistantReply:
      "You spent ₹350 at Third Wave Coffee on Apr 25. I also found a duplicate ₹350 draft ready for deletion once you confirm.",
    proposalTitle: "Proposed delete",
    proposalDetail: "Delete duplicate expense · Third Wave Coffee ₹350 (Apr 25)",
    proposalChannelNote: "Both Spensa AI and MCP write tools use explicit confirmation.",
    confirmLabel: "Confirm",
    cancelLabel: "Cancel",
    resetLabel: "Reset preview",
    pendingStatus: "Pending confirmation. Nothing changes until you confirm.",
    confirmedStatus: "Confirmed in preview. The duplicate entry deletes only when confirmed.",
    cancelledStatus: "Cancelled. All tracked transactions remain unchanged.",
  },
  vehiclesAnalyticsScene: {
    vehicles: [
      {
        id: "classic-350",
        vehicleType: "bike",
        vehiclePhotoSrc: "/images/vehicle-bike.jpg",
        vehiclePhotoAlt: "Classic 350 motorcycle",
        vehicleName: "Classic 350",
        vehicleDetail: "18,420 km odometer · Petrol bike",
        serviceBadge: "Service due in 18 days",
        frequencyPromptLabel: "Test petrol refill frequency",
        frequencyOptions: [
          {
            id: "monthly",
            label: "Monthly once",
            cadenceLabel: "Every 30 days",
            mileageValue: "34.5 km/L",
            avgVehicleSpend: "₹2,850 / mo",
            avgPetrolSpend: "₹2,100 / mo",
          },
          {
            id: "twice-monthly",
            label: "Twice a month",
            cadenceLabel: "Every 15 days",
            mileageValue: "34.5 km/L",
            avgVehicleSpend: "₹3,150 / mo",
            avgPetrolSpend: "₹2,400 / mo",
          },
          {
            id: "weekly",
            label: "Weekly",
            cadenceLabel: "Every 7 days",
            mileageValue: "34.5 km/L",
            avgVehicleSpend: "₹3,550 / mo",
            avgPetrolSpend: "₹2,800 / mo",
          },
        ],
        vehicleEntries: [
          {
            id: "v-fuel-bike",
            iconKind: "fuel",
            title: "Fuel fill-up · 20.4 L petrol",
            meta: "Apr 26 · 18,420 km · 34.5 km/L logged",
            value: "₹2,100",
          },
          {
            id: "v-service-bike",
            iconKind: "maintenance",
            title: "Bike service receipt · Periodic check",
            meta: "Apr 05 · Oil & brake pad invoice saved",
            value: "₹1,450 · Receipt",
          },
        ],
      },
      {
        id: "hyundai-creta",
        vehicleType: "car",
        vehiclePhotoSrc: "/images/vehicle-car.jpg",
        vehiclePhotoAlt: "Hyundai Creta car",
        vehicleName: "Hyundai Creta",
        vehicleDetail: "42,860 km odometer · Petrol car",
        serviceBadge: "Service due in 34 days",
        frequencyPromptLabel: "Test fuel refill frequency",
        frequencyOptions: [
          {
            id: "monthly",
            label: "Monthly once",
            cadenceLabel: "Every 30 days",
            mileageValue: "16.8 km/L",
            avgVehicleSpend: "₹6,450 / mo",
            avgPetrolSpend: "₹4,600 / mo",
          },
          {
            id: "twice-monthly",
            label: "Twice a month",
            cadenceLabel: "Every 15 days",
            mileageValue: "16.8 km/L",
            avgVehicleSpend: "₹8,200 / mo",
            avgPetrolSpend: "₹6,800 / mo",
          },
          {
            id: "weekly",
            label: "Weekly",
            cadenceLabel: "Every 7 days",
            mileageValue: "16.8 km/L",
            avgVehicleSpend: "₹10,400 / mo",
            avgPetrolSpend: "₹9,100 / mo",
          },
        ],
        vehicleEntries: [
          {
            id: "v-fuel-car",
            iconKind: "fuel",
            title: "Fuel fill-up · 44.6 L petrol",
            meta: "Apr 24 · 42,860 km · 16.8 km/L logged",
            value: "₹4,600",
          },
          {
            id: "v-service-car",
            iconKind: "maintenance",
            title: "Car service receipt · 40k km service",
            meta: "Apr 08 · Engine oil & alignment invoice saved",
            value: "₹4,850 · Receipt",
          },
        ],
      },
    ],
    vehiclePhotoSrc: "/images/vehicle-bike.jpg",
    vehiclePhotoAlt: "Classic 350 motorcycle",
    vehicleName: "Classic 350",
    vehicleDetail: "18,420 km odometer · Bike or car",
    serviceBadge: "Service due in 18 days",
    frequencyPromptLabel: "Test fuel refill frequency",
    frequencyOptions: [
      {
        id: "monthly",
        label: "Monthly once",
        cadenceLabel: "Every 30 days",
        mileageValue: "34.5 km/L",
        avgVehicleSpend: "₹2,850 / mo",
        avgPetrolSpend: "₹2,100 / mo",
      },
      {
        id: "twice-monthly",
        label: "Twice a month",
        cadenceLabel: "Every 15 days",
        mileageValue: "34.5 km/L",
        avgVehicleSpend: "₹3,150 / mo",
        avgPetrolSpend: "₹2,400 / mo",
      },
      {
        id: "weekly",
        label: "Weekly",
        cadenceLabel: "Every 7 days",
        mileageValue: "34.5 km/L",
        avgVehicleSpend: "₹3,550 / mo",
        avgPetrolSpend: "₹2,800 / mo",
      },
    ],
    vehicleEntries: [
      {
        id: "v-fuel",
        iconKind: "fuel",
        title: "Fuel fill-up · 20.4 L petrol",
        meta: "Apr 26 · 18,420 km · 34.5 km/L logged",
        value: "₹2,100",
      },
      {
        id: "v-service",
        iconKind: "maintenance",
        title: "Service receipt · Periodic check",
        meta: "Apr 05 · Oil & brake pad invoice saved",
        value: "₹1,450 · Receipt",
      },
    ],
  },
  trust: {
    id: "stay-in-control",
    enabled: true,
    theme: "light",
    eyebrow: "Privacy & access control",
    headline: "Control visibility, MCP permissions, and data exports.",
    copy: "Mask financial amounts anytime on screen, set exact permissions for MCP tools, enable optional two-factor authentication, and export your records.",
    privacyToggleLabel: "Privacy Mode",
    privacyToggleDescription: "Hides balances in the interface and redacts amounts in MCP reads",
    safeToSpendSample: "₹30,000",
    bankBalanceSample: "₹83,000",
    mcpHeading: "MCP permission scope",
    mcpOptions: [
      {
        id: "read",
        label: "Read only",
        summary: "Reads balances, transactions, and plans without write access.",
      },
      {
        id: "write",
        label: "Read + Propose",
        summary: "Proposes transaction, budget, or plan updates that pause for confirmation.",
      },
    ],
    securityControls: [
      {
        id: "two-factor",
        title: "Optional two-factor authentication",
        description: "Protect account sign-in with an authenticator code.",
      },
      {
        id: "export",
        title: "JSON & CSV export",
        description: "Download your financial records anytime from settings.",
      },
      {
        id: "notifications",
        title: "Threshold & reminder alerts",
        description: "In-app notifications stay on; Telegram, Slack, and Email connect optionally.",
      },
    ],
  },
  faq: {
    id: "faq",
    enabled: true,
    theme: "alt",
    eyebrow: "Questions",
    headline: "How Spenmate keeps you informed.",
    items: [
      {
        id: "safe-to-spend",
        question: "How is Safe-to-Spend calculated?",
        answer:
          "Safe-to-Spend starts with eligible bank and cash balances, then subtracts reserved goals, upcoming bills, scheduled commitment reserves, planned credit card payments, active budget caps, and Smart Save reserves. Credit availability and investments stay separate.",
      },
      {
        id: "gmail-review",
        question: "Does Gmail access scan all email or post transactions automatically?",
        answer:
          "No. When Gmail sync is available, Spenmate will use read-only access focused on transaction alert messages and place matches in a review queue where you accept, edit, merge with an existing transaction, or reject each entry. Gmail sync is not active yet, and Spenmate does not read SMS messages.",
      },
      {
        id: "smart-save-goals",
        question: "How does Smart Save work, and does it move real money?",
        answer:
          "You configure round-up rules by spending range (for example rounding a ₹987 expense to ₹1,000 to set aside ₹13). Smart Save reserves that difference virtually in your chosen account without initiating bank transfers.",
      },
      {
        id: "spensa-mcp",
        question: "How do Spensa AI and MCP keep financial edits under my control?",
        answer:
          "Spensa uses your own encrypted Claude, ChatGPT, or Gemini API key server-side. Both Spensa AI and MCP write tools return pending proposals that execute only after you explicitly confirm.",
      },
      {
        id: "imports-vehicles",
        question: "What else can I import or manage on the web?",
        answer:
          "Add income and expenses manually, upload CSV or PDF statements up to 10 MB for row review, extract receipt photos in Spensa, manage vehicle expenses, fuel logs, maintenance, and documents, and export records as JSON or CSV.",
      },
    ],
  },
  closingCta: {
    id: "get-started",
    theme: "dark",
    eyebrow: "Spenmate",
    headline: "Make your next spending decision with clear context.",
    copy: "See owned cash beside what is planned, bring transactions together safely, and approve every proposed edit.",
    primaryCta: { label: "Create your account", href: "/signup" },
    secondaryCta: { label: "Login", href: "/login" },
  },
  footer: {
    brandName: "Spenmate",
    tagline: "Personal cash clarity, reviewed records, and confirmation-first AI.",
    contactHeading: "Connect",
    emailAddress: "hello@santhoshdesign.com",
    emailHref: "mailto:hello@santhoshdesign.com",
    linkedInLabel: "LinkedIn",
    linkedInHref: "https://www.linkedin.com/in/santhoshdesign/",
    linkedInLogoSrc: "/images/brand/linkedin.svg",
    linkedInLogoAlt: "LinkedIn icon",
    legalHeading: "Legal",
    copyrightNotice: "© 2026 Spenmate.",
    designerCreditPrefix: "Vibecoded by Santhosh Shanmugavel",
    designerCreditLabel: "santhoshdesign.com",
    designerCreditHref: "https://santhoshdesign.com",
    legalLinks: [
      { label: "Privacy Policy", href: "/privacy" },
      { label: "Terms of Service", href: "/terms" },
    ],
  },
};

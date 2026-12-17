export interface BotCatalogMeta {
  id: string;
  name: string;
  description: string;
  safety: 'Risky' | 'Safer';
}

export interface FailureScenarioMeta {
  id: string;
  title: string;
  description: string;
  icon: 'reply_lost' | 'never_arrived' | 'exchange_down' | 'late_arrival' | 'rejected' | 'error_but_kept';
}

export const BUILTIN_BOT_IDS = [
  'blind_retry',
  'check_first',
  'wait_recheck',
  'capped_retry',
  'stop_and_alert',
  'silent',
] as const;

export const BOT_CATALOG: Record<string, BotCatalogMeta> = {
  blind_retry: {
    id: 'blind_retry',
    name: 'Blind-retry bot',
    description: 'Retries immediately if no reply arrives, without checking Delta first.',
    safety: 'Risky',
  },
  check_first: {
    id: 'check_first',
    name: 'Check-first bot',
    description: 'Checks if the order is already on Delta before placing a retry.',
    safety: 'Safer',
  },
  wait_recheck: {
    id: 'wait_recheck',
    name: 'Wait-and-recheck bot',
    description: 'Waits briefly after a timeout and rechecks Delta up to 3 times before alerting.',
    safety: 'Safer',
  },
  capped_retry: {
    id: 'capped_retry',
    name: 'Capped-retry bot',
    description: 'Pauses and retries rejected orders up to 3 times, then stops and alerts.',
    safety: 'Safer',
  },
  stop_and_alert: {
    id: 'stop_and_alert',
    name: 'Stop-and-alert bot',
    description: 'Stops right away on any failure and alerts the trader without retrying.',
    safety: 'Safer',
  },
  silent: {
    id: 'silent',
    name: 'Silent-error bot',
    description: 'Catches errors quietly and exits with no alert and no recovery.',
    safety: 'Risky',
  },
};

export const FAILURE_SCENARIOS: FailureScenarioMeta[] = [
  {
    id: 'reply_lost',
    title: 'Reply gets lost',
    description: 'The exchange took the order, but the bot never hears back.',
    icon: 'reply_lost',
  },
  {
    id: 'never_arrived',
    title: 'Order never arrives',
    description: 'The request is lost before it reaches the exchange.',
    icon: 'never_arrived',
  },
  {
    id: 'exchange_down',
    title: "Exchange can't be checked",
    description: "The bot can't look up its order.",
    icon: 'exchange_down',
  },
  {
    id: 'late_arrival',
    title: 'Order arrives late',
    description: 'The exchange processes it after the bot gave up.',
    icon: 'late_arrival',
  },
  {
    id: 'rejected',
    title: 'Order is rejected',
    description: 'The exchange rejects the order due to a rate limit or temporary error.',
    icon: 'rejected',
  },
  {
    id: 'error_but_kept',
    title: 'Error, but the order went through',
    description: 'Delta accepted and saved the order, then sent back an error response.',
    icon: 'error_but_kept',
  },
];

export const SPECIAL_SCENARIOS = {
  auto: {
    id: 'auto',
    title: 'Let AI choose',
    description: 'Picks the scenario most likely to expose weaknesses found in the code scan.',
  },
  none: {
    id: 'none',
    title: 'Control run (no failure)',
    description: 'Sends a normal order with no injected network or exchange fault.',
  },
} as const;

export function getBotMeta(id: string, fallbackName?: string): BotCatalogMeta {
  const known = BOT_CATALOG[id];
  if (known) return known;
  return {
    id,
    name: fallbackName || id,
    description: 'Built-in trading bot.',
    safety: 'Safer',
  };
}

export function getScenarioTitle(scenarioId?: string | null): string {
  if (!scenarioId) return 'Selected test';
  if (scenarioId === 'auto') return SPECIAL_SCENARIOS.auto.title;
  if (scenarioId === 'none') return SPECIAL_SCENARIOS.none.title;
  const match = FAILURE_SCENARIOS.find((s) => s.id === scenarioId);
  return match ? match.title : scenarioId;
}

export function formatRuleFinding(rule: string, message: string): string {
  const cleanMsg = message.replace(/\bAST\b/g, 'code scan');
  switch (rule) {
    case 'R1':
      return `Timeout handler places a retry without checking Delta first (${cleanMsg})`;
    case 'R2':
      return `Retry loop has no limit on attempts (${cleanMsg})`;
    case 'R3':
      return `Order request is missing a unique client order ID (${cleanMsg})`;
    case 'R4':
      return `Exchange request has no timeout limit (${cleanMsg})`;
    case 'R5':
      return `Error handler hides the failure without alerting you (${cleanMsg})`;
    case 'R6':
      return `Retries happen immediately with no pause (${cleanMsg})`;
    case 'R7':
      return `Invalid order size (${cleanMsg})`;
    case 'R8':
      return `Order result is not verified (${cleanMsg})`;
    default:
      return cleanMsg;
  }
}

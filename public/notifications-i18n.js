const rows = [
  [
    "Уведомления в Telegram",
    "Telegram notifications",
    "Avisos en Telegram",
    "Notificações no Telegram",
    "Telegram-Benachrichtigungen",
    "Messages d’alerte dans Telegram",
    "Telegram 通知",
  ],
  [
    "Подключённый бот автоматически присылает уведомления из колонки «Телефон». Тихие часы действуют и там.",
    "The connected bot automatically sends notifications enabled in the “Phone” column. Quiet hours apply there too.",
    "El bot conectado envía automáticamente los avisos activados en la columna «Teléfono». También se respetan las horas de silencio.",
    "O bot conectado envia automaticamente as notificações ativadas na coluna “Telefone”. O horário silencioso também se aplica.",
    "Der verbundene Bot sendet automatisch die in der Spalte „Telefon“ aktivierten Benachrichtigungen. Die Ruhezeiten gelten auch dort.",
    "Le bot connecté envoie automatiquement les messages d’alerte activés dans la colonne « Téléphone ». Les heures calmes s’appliquent aussi.",
    "連携済みのボットが、「電話」列で有効にした通知を自動で送信します。おやすみ時間も適用されます。",
  ],
];
export const notificationCatalogs = Object.fromEntries(
  ["ru", "en", "es", "pt-BR", "de", "fr", "ja"].map((locale, index) => [
    locale, Object.fromEntries(rows.map(row => [row[0], row[index]])),
  ]),
);

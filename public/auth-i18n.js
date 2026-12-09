// Общие фразы для формы регистрации, ошибок API и письма с кодом.
const rows = [
  ['Подтверждение почты', 'Email verification', 'Verificación del correo', 'Verificação de e-mail', 'E-Mail-Bestätigung', 'Vérification de l’adresse e-mail', 'メールアドレスの確認'],
  ['Мы отправили код на {email}.', 'We sent a code to {email}.', 'Enviamos un código a {email}.', 'Enviamos um código para {email}.', 'Wir haben einen Code an {email} gesendet.', 'Nous avons envoyé un code à {email}.', '{email} にコードを送信しました。'],
  ['Код из письма', 'Code from the email', 'Código del correo', 'Código do e-mail', 'Code aus der E-Mail', 'Code reçu par e-mail', 'メールで届いたコード'],
  ['Подтвердить почту', 'Verify email', 'Verificar correo', 'Verificar e-mail', 'E-Mail bestätigen', 'Vérifier l’adresse e-mail', 'メールを確認する'],
  ['Отправить код ещё раз', 'Resend code', 'Reenviar código', 'Reenviar código', 'Code erneut senden', 'Renvoyer le code', 'コードを再送する'],
  ['Изменить адрес', 'Change email address', 'Cambiar dirección de correo', 'Alterar endereço de e-mail', 'E-Mail-Adresse ändern', 'Modifier l’adresse e-mail', 'アドレスを変更する'],
  ['Код отправлен повторно.', 'We sent the code again.', 'Volvimos a enviar el código.', 'Enviamos o código novamente.', 'Wir haben den Code erneut gesendet.', 'Nous avons renvoyé le code.', 'コードを再送しました。'],
  ['Введите шестизначный код.', 'Enter the six-digit code.', 'Introduce el código de seis dígitos.', 'Digite o código de seis dígitos.', 'Gib den sechsstelligen Code ein.', 'Saisissez le code à six chiffres.', '6桁のコードを入力してください。'],
  ['Неверный код подтверждения.', 'The verification code is incorrect.', 'El código de verificación es incorrecto.', 'O código de verificação está incorreto.', 'Der Bestätigungscode ist falsch.', 'Le code de vérification est incorrect.', '確認コードが正しくありません。'],
  ['Код подтверждения истёк. Запросите новый.', 'The verification code has expired. Request a new one.', 'El código de verificación ha caducado. Solicita uno nuevo.', 'O código de verificação expirou. Solicite um novo.', 'Der Bestätigungscode ist abgelaufen. Fordere einen neuen an.', 'Le code de vérification a expiré. Demandez-en un nouveau.', '確認コードの有効期限が切れました。新しいコードをリクエストしてください。'],
  ['Слишком много попыток. Запросите новый код.', 'Too many attempts. Request a new code.', 'Demasiados intentos. Solicita un código nuevo.', 'Muitas tentativas. Solicite um novo código.', 'Zu viele Versuche. Fordere einen neuen Code an.', 'Trop de tentatives. Demandez un nouveau code.', '試行回数の上限に達しました。新しいコードをリクエストしてください。'],
  ['Слишком рано запрашивать новый код. Попробуйте позже.', 'It is too soon to request a new code. Try again later.', 'Es demasiado pronto para solicitar otro código. Inténtalo más tarde.', 'Ainda é cedo para solicitar outro código. Tente novamente mais tarde.', 'Ein neuer Code kann noch nicht angefordert werden. Versuche es später erneut.', 'Il est trop tôt pour demander un nouveau code. Réessayez plus tard.', '新しいコードをリクエストするには、しばらく待ってからもう一度お試しください。'],
  ['Не удалось отправить код подтверждения. Попробуйте позже.', 'We could not send the verification code. Try again later.', 'No pudimos enviar el código de verificación. Inténtalo más tarde.', 'Não foi possível enviar o código de verificação. Tente novamente mais tarde.', 'Der Bestätigungscode konnte nicht gesendet werden. Versuche es später erneut.', 'Impossible d’envoyer le code de vérification. Réessayez plus tard.', '確認コードを送信できませんでした。後でもう一度お試しください。'],
  ['Код подтверждения Кизуны', 'Kizuna verification code', 'Código de verificación de Kizuna', 'Código de verificação do Kizuna', 'Kizuna-Bestätigungscode', 'Code de vérification Kizuna', 'Kizuna の確認コード'],
  ['Код подтверждения Кизуны: {code}', 'Kizuna verification code: {code}', 'Código de verificación de Kizuna: {code}', 'Código de verificação do Kizuna: {code}', 'Kizuna-Bestätigungscode: {code}', 'Code de vérification Kizuna : {code}', 'Kizuna の確認コード：{code}'],
  ['Код действует 10 минут. Если вы не регистрировались в Кизуне, просто проигнорируйте письмо.', 'The code is valid for 10 minutes. If you did not sign up for Kizuna, you can ignore this email.', 'El código es válido durante 10 minutos. Si no te registraste en Kizuna, puedes ignorar este correo.', 'O código é válido por 10 minutos. Se você não se cadastrou no Kizuna, pode ignorar este e-mail.', 'Der Code ist 10 Minuten gültig. Wenn du dich nicht bei Kizuna registriert hast, kannst du diese E-Mail ignorieren.', 'Le code est valable 10 minutes. Si vous ne vous êtes pas inscrit à Kizuna, vous pouvez ignorer cet e-mail.', 'コードの有効期限は10分です。Kizuna に登録していない場合は、このメールを無視してください。'],
];

export const authCatalogs = Object.fromEntries(
  ['ru', 'en', 'es', 'pt-BR', 'de', 'fr', 'ja'].map(
    (locale, index) => [locale, Object.fromEntries(rows.map((row) => [row[0], row[index]]))],
  ),
);

import logging
from telegram import Update, InlineKeyboardButton, InlineKeyboardMarkup
from telegram.ext import ContextTypes, ConversationHandler
from database.db import db
from config import PAYMENT_METHODS, ADMIN_ID

logger = logging.getLogger(__name__)

WAITING_FOR_DEPOSIT_RECEIPT = 1

async def deposit_menu_handler(update: Update, context: ContextTypes.DEFAULT_TYPE):
    query = update.callback_query
    await query.answer()

    default_dep_text = (
        "💳 **بوابة شحن الرصيد:**\n"
        "━━━━━━━━━━━━━━━━━━\n"
        "اختر طريقة الدفع المناسبة لك لإظهار بيانات التحويل:\n\n"
        "📌 بعد التحويل، ستتمكن من إرسال صورة إشعار/إيصال الدفع لتأكيد الإيداع في محفظتك فوراً."
    )
    text = db.get_setting("deposit_text", default_dep_text)

    methods = db.get_payment_methods()
    buttons = []
    for key, data in methods.items():
        buttons.append([InlineKeyboardButton(f"💵 {data['title']}", callback_data=f"dep_method_{key}")])
    buttons.append([InlineKeyboardButton("🔙 العودة للقائمة الرئيسية", callback_data="main_menu")])

    await query.edit_message_text(text=text, reply_markup=InlineKeyboardMarkup(buttons), parse_mode="Markdown")

async def deposit_method_selected(update: Update, context: ContextTypes.DEFAULT_TYPE):
    query = update.callback_query
    await query.answer()

    method_key = query.data.replace("dep_method_", "")
    methods = db.get_payment_methods()
    method = methods.get(method_key)
    if not method:
        await query.edit_message_text("طريقة دفع غير صالحة.")
        return

    context.user_data["deposit_method"] = method_key
    context.user_data["deposit_method_title"] = method["title"]

    text = (
        f"💳 **بيانات التحويل عبر: {method['title']}**\n"
        "━━━━━━━━━━━━━━━━━━\n"
        f"{method['details']}\n"
        "━━━━━━━━━━━━━━━━━━\n"
        "📝 **خطوات تأكيد الإيداع:**\n"
        "1. قم بالتحويل إلى الحساب أعلاه.\n"
        "2. قم بالتقاط صورة (Screenshot) لإشعار أو إيصال التحويل.\n"
        "3. اضغط على زر «إرسال إشعار التحويل» أدناه ثم أرسل الصورة هنا."
    )

    keyboard = [
        [InlineKeyboardButton("📸 إرسال إشعار التحويل الآن", callback_data=f"start_submit_receipt_{method_key}")],
        [InlineKeyboardButton("🔙 اختيار طريقة دفع أخرى", callback_data="deposit_menu")]
    ]
    await query.edit_message_text(text=text, reply_markup=InlineKeyboardMarkup(keyboard), parse_mode="Markdown")

async def ask_receipt_step(update: Update, context: ContextTypes.DEFAULT_TYPE) -> int:
    query = update.callback_query
    await query.answer()

    method_key = query.data.replace("start_submit_receipt_", "")
    context.user_data["deposit_method"] = method_key

    msg = (
        "📸 **يرجى الآن إرسال صورة الإيصال (Screenshot):**\n\n"
        "يمكنك كتابة المبلغ المحول في وصف الصورة (Caption) أو إرسال الصورة مباشرة وسيقوم المشرف بمطابقتها وإيداع الرصيد فوراً.\n\n"
        "⚠️ لإلغاء العملية في أي وقت أرسل /cancel"
    )
    await query.message.reply_text(msg, parse_mode="Markdown")
    return WAITING_FOR_DEPOSIT_RECEIPT

async def receive_receipt_photo(update: Update, context: ContextTypes.DEFAULT_TYPE) -> int:
    user = update.effective_user
    photo = update.message.photo[-1] if update.message.photo else None
    
    if not photo:
        await update.message.reply_text("⚠️ يرجى إرسال صورة إشعار التحويل بشكل صحيح.")
        return WAITING_FOR_DEPOSIT_RECEIPT

    # Try parsing amount from caption, default to 1.0 or whatever is entered
    caption = update.message.caption or ""
    amount = 1.0
    for word in caption.split():
        clean_word = word.replace("$", "").replace("USD", "").strip()
        try:
            val = float(clean_word)
            if val > 0:
                amount = val
                break
        except ValueError:
            continue

    method_key = context.user_data.get("deposit_method", "other")
    methods = db.get_payment_methods()
    method_title = methods.get(method_key, {}).get("title", method_key)

    deposit_id = db.create_deposit(
        user_id=user.id,
        method=method_title,
        amount=amount,
        receipt_file_id=photo.file_id
    )

    # Confirm to user
    await update.message.reply_text(
        f"✅ **تم استلام طلب شحن الرصيد بنجاح!**\n"
        f"━━━━━━━━━━━━━━━━━━\n"
        f"🔢 **رقم الطلب:** `#{deposit_id}`\n"
        f"💳 **الطريقة:** {method_title}\n"
        f"💰 **المبلغ التقريبي:** `${amount:.2f}`\n\n"
        f"⏳ طلبك الآن قيد المراجعة لدى الإدارة. سيتم إشعارك فور تأكيد الإيداع في محفظتك.",
        parse_mode="Markdown"
    )

    # Notify Admin immediately with photo and action buttons
    admin_caption = (
        f"🔔 **طلب شحن رصيد جديد!**\n"
        f"━━━━━━━━━━━━━━━━━━\n"
        f"🔢 **رقم الطلب:** `#{deposit_id}`\n"
        f"👤 **المستخدم:** {user.first_name} (@{user.username or 'بدون معرف'})\n"
        f"🆔 **معرّف تيليجرام:** `{user.id}`\n"
        f"💳 **طريقة التحويل:** {method_title}\n"
        f"💰 **المبلغ المدخل:** `${amount:.2f}`\n"
        f"📝 **ملاحظات المستخدم:** {caption or 'لا يوجد'}"
    )

    admin_keyboard = [
        [
            InlineKeyboardButton("✅ موافقة وإيداع الرصيد", callback_data=f"adm_appr_dep_{deposit_id}"),
            InlineKeyboardButton("❌ رفض الطلب", callback_data=f"adm_rejc_dep_{deposit_id}")
        ]
    ]

    try:
        await context.bot.send_photo(
            chat_id=ADMIN_ID,
            photo=photo.file_id,
            caption=admin_caption,
            reply_markup=InlineKeyboardMarkup(admin_keyboard),
            parse_mode="Markdown"
        )
    except Exception as e:
        logger.error(f"Failed to notify admin of deposit #{deposit_id}: {e}")

    context.user_data.clear()
    return ConversationHandler.END

async def cancel_deposit(update: Update, context: ContextTypes.DEFAULT_TYPE) -> int:
    context.user_data.clear()
    await update.message.reply_text("تم إلغاء عملية شحن الرصيد. يمكنك العودة للقائمة الرئيسية عبر /start")
    return ConversationHandler.END

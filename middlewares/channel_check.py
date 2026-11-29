import time
import logging
from typing import List, Dict, Any, Tuple
from telegram import Update, InlineKeyboardButton, InlineKeyboardMarkup
from telegram.ext import ContextTypes
from config import ADMIN_ID
from database.db import db

logger = logging.getLogger(__name__)

# In-memory cache for channel verification: user_id -> dict of channel_id -> timestamp
_USER_CHANNEL_CACHE: Dict[int, Dict[str, float]] = {}
CACHE_TTL = 600  # 10 minutes cache per user per channel

async def check_user_subscriptions(context: ContextTypes.DEFAULT_TYPE, user_id: int, force_check: bool = False) -> Tuple[bool, List[Dict[str, Any]]]:
    """
    Checks if a user is subscribed to all active required channels and groups.
    Returns (is_all_subscribed, missing_channels_list).
    """
    if user_id == ADMIN_ID:
        return True, []

    channels = db.get_required_channels()
    if not channels:
        return True, []

    now = time.time()
    user_cache = _USER_CHANNEL_CACHE.setdefault(user_id, {})
    missing_channels = []

    for chan in channels:
        raw_cid = str(chan["channel_id"]).strip()
        # Check cache if not force_check
        if not force_check and raw_cid in user_cache:
            if (now - user_cache[raw_cid]) < CACHE_TTL:
                continue

        try:
            cid = int(raw_cid) if (raw_cid.startswith("-") and raw_cid[1:].isdigit()) or raw_cid.isdigit() else raw_cid
            member = await context.bot.get_chat_member(chat_id=cid, user_id=user_id)
            if member.status in ["creator", "administrator", "member", "restricted"]:
                user_cache[raw_cid] = now
            else:
                missing_channels.append(chan)
        except Exception as e:
            logger.warning(f"Could not verify chat member for channel {raw_cid}: {e}")
            # If the bot cannot check (e.g. not admin in that channel or transient network issue), do not block the user
            user_cache[raw_cid] = now

    is_all_subscribed = len(missing_channels) == 0
    return is_all_subscribed, missing_channels

async def is_subscribed(context: ContextTypes.DEFAULT_TYPE, user_id: int, force_check: bool = False) -> bool:
    """Convenience boolean check for subscription across all channels."""
    is_sub, _ = await check_user_subscriptions(context, user_id, force_check=force_check)
    return is_sub

def get_join_channel_keyboard(missing_channels: List[Dict[str, Any]] = None) -> InlineKeyboardMarkup:
    """Returns dynamic join buttons for each missing channel/group + check button."""
    if missing_channels is None:
        missing_channels = db.get_required_channels()

    keyboard = []
    for chan in missing_channels:
        title = chan.get("title", "القناة الرسمية")
        link = chan.get("invite_link", "https://t.me")
        keyboard.append([InlineKeyboardButton(f"📢 {title}", url=link)])

    keyboard.append([InlineKeyboardButton("✅ تحقق من الاشتراك الآن", callback_data="check_subscription")])
    return InlineKeyboardMarkup(keyboard)

def get_subscription_text(missing_channels: List[Dict[str, Any]] = None) -> str:
    default_text = (
        "⚠️ **عذراً، يجب عليك الانضمام إلى القنوات والمجموعات التالية أولاً لاستخدام البوت!**\n\n"
        "👇 يرجى الانضمام إلى الروابط أدناه ثم الضغط على زر «تحقق من الاشتراك»:"
    )
    custom = db.get_setting("channel_sub_text", "")
    return custom if custom else default_text

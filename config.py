import os
from pathlib import Path

BASE_DIR = Path(__file__).resolve().parent
DATA_DIR = BASE_DIR / "data"
DATA_DIR.mkdir(exist_ok=True)

# Automatically load .env if present
env_file = BASE_DIR / ".env"
if env_file.exists():
    try:
        with open(env_file, "r", encoding="utf-8") as f:
            for line in f:
                line = line.strip()
                if line and not line.startswith("#") and "=" in line:
                    k, v = line.split("=", 1)
                    os.environ.setdefault(k.strip(), v.strip())
    except Exception:
        pass

BOT_TOKEN = os.getenv("BOT_TOKEN", "")
ADMIN_ID = int(os.getenv("ADMIN_ID", "0"))
CHANNEL_ID = int(os.getenv("CHANNEL_ID", "0"))
CHANNEL_USERNAME = os.getenv("CHANNEL_USERNAME", "")
CHANNEL_INVITE_LINK = os.getenv("CHANNEL_INVITE_LINK", "")

DB_PATH = DATA_DIR / "numberservi.db"

# Referral reward in dollars/credits for each verified friend invited
REFERRAL_REWARD = 0.05

# Supported Payment Methods for deposit requests
PAYMENT_METHODS = {
    "kuraimi": {
        "title": "بنك الكريمي (حساب / محفظة مميز)",
        "details": "رقم الحساب: 3001234567\nالاسم: خدمات نمبر برو\nالعملة: ريال يمني / ريال سعودي / دولار"
    },
    "jeeb": {
        "title": "محفظة جيب / كاش",
        "details": "رقم المحفظة: 777000111\nالاسم: خدمات نمبر"
    },
    "binance": {
        "title": "Binance Pay / USDT (TRC20)",
        "details": "Binance Pay ID: 1790537848\nأو شبكة USDT TRC20:\nTYDzsPxxxxxxSampleWalletAddressxxxxxx"
    },
    "asia_zain": {
        "title": "آسيا سيل / زين كاش / فودافون كاش",
        "details": "تواصل مع الإدارة أو أرسل كرت التعبئة مباشرة مع الإشعار"
    }
}

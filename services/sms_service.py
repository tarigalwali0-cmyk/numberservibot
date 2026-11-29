import httpx
import logging
from typing import Dict, Any, Optional
from database.db import db

logger = logging.getLogger(__name__)

class HeroSMSClient:
    """Hero-SMS (hero-sms.com) Virtual SMS Numbers Client.
    Uses the industry-standard handler_api.php protocol.
    """
    def __init__(self):
        self.base_url = "https://hero-sms.com/stubs/handler_api.php"

    def get_api_key(self) -> str:
        return db.get_setting("herosms_api_key", "").strip()

    def set_api_key(self, api_key: str):
        db.set_setting("herosms_api_key", api_key.strip())

    async def get_balance(self) -> Optional[float]:
        """Checks the balance of the linked Hero-SMS account."""
        api_key = self.get_api_key()
        if not api_key:
            return None
        params = {"api_key": api_key, "action": "getBalance"}
        try:
            async with httpx.AsyncClient(timeout=15.0) as client:
                res = await client.get(self.base_url, params=params)
                text = res.text.strip()
                if "ACCESS_BALANCE" in text:
                    balance_str = text.split(":")[1].strip()
                    return float(balance_str)
                logger.error(f"Hero-SMS getBalance error: {text}")
                return None
        except Exception as e:
            logger.error(f"Hero-SMS getBalance request failed: {e}")
            return None

    async def get_number(self, service: str = "wa", country: str = "0") -> Optional[Dict[str, str]]:
        """Orders a virtual number from Hero-SMS for WhatsApp (wa), Telegram (tg), etc."""
        api_key = self.get_api_key()
        if not api_key:
            return None
        params = {
            "api_key": api_key,
            "action": "getNumber",
            "service": service,
            "country": country
        }
        try:
            async with httpx.AsyncClient(timeout=15.0) as client:
                res = await client.get(self.base_url, params=params)
                text = res.text.strip()
                if "ACCESS_NUMBER" in text:
                    parts = text.split(":")
                    activation_id = parts[1].strip()
                    phone = parts[2].strip()
                    return {"id": activation_id, "phone": phone}
                logger.error(f"Hero-SMS getNumber response: {text}")
                return None
        except Exception as e:
            logger.error(f"Hero-SMS getNumber request failed: {e}")
            return None

    async def get_status_and_code(self, activation_id: str) -> Dict[str, Any]:
        """Polls for incoming SMS code.
        Returns:
            {"status": "ok", "code": "123456"}
            {"status": "waiting"}
            {"status": "cancelled"}
            {"status": "error", "message": "..."}
        """
        api_key = self.get_api_key()
        if not api_key:
            return {"status": "error", "message": "API Key is missing"}
        params = {
            "api_key": api_key,
            "action": "getStatus",
            "id": activation_id
        }
        try:
            async with httpx.AsyncClient(timeout=15.0) as client:
                res = await client.get(self.base_url, params=params)
                text = res.text.strip()
                if "STATUS_OK" in text:
                    parts = text.split(":")
                    code = parts[1].strip() if len(parts) > 1 else text
                    return {"status": "ok", "code": code}
                elif "STATUS_WAIT_CODE" in text:
                    return {"status": "waiting"}
                elif "STATUS_CANCEL" in text:
                    return {"status": "cancelled"}
                return {"status": "waiting", "raw": text}
        except Exception as e:
            logger.error(f"Hero-SMS getStatus failed: {e}")
            return {"status": "error", "message": str(e)}

    async def set_status(self, activation_id: str, status_code: int) -> bool:
        """Sets status:
        status=1 (ready for SMS)
        status=3 (request another code)
        status=6 (finish and close activation)
        status=8 (cancel number and refund)
        """
        api_key = self.get_api_key()
        if not api_key:
            return False
        params = {
            "api_key": api_key,
            "action": "setStatus",
            "status": str(status_code),
            "id": activation_id
        }
        try:
            async with httpx.AsyncClient(timeout=15.0) as client:
                res = await client.get(self.base_url, params=params)
                text = res.text.strip()
                return "ACCESS" in text
        except Exception as e:
            logger.error(f"Hero-SMS setStatus failed: {e}")
            return False

sms_client = HeroSMSClient()

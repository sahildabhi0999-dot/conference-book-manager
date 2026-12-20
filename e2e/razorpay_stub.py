"""Local stand-in for Razorpay's REST API, for end-to-end tests only. It is NOT a payment gateway.

It answers the calls the backend makes (POST /v1/orders, GET /v1/payments/{id}) and offers
POST /__pay, which plays the customer finishing Razorpay's checkout and returns the signed result.

    python e2e/razorpay_stub.py            # listens on 127.0.0.1:8770
    Backend settings for a test run:
    RAZORPAY_KEY_ID=rzp_test_localstub RAZORPAY_KEY_SECRET=stub-key-secret
    RAZORPAY_API_BASE=http://127.0.0.1:8770
"""
import base64, hashlib, hmac, itertools, json, secrets, sys
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

KEY_ID, SECRET = "rzp_test_localstub", "stub-key-secret"
orders, payments, ids = {}, {}, itertools.count(1)
# Order ids must stay unique across restarts of the stub: the database keeps earlier orders.
RUN = secrets.token_hex(3).upper()

class H(BaseHTTPRequestHandler):
    def log_message(self, *a): pass
    def reply(self, code, body):
        data = json.dumps(body).encode()
        self.send_response(code); self.send_header("Content-Type", "application/json"); self.send_header("Content-Length", str(len(data))); self.end_headers(); self.wfile.write(data)
    def authed(self):
        expected = "Basic " + base64.b64encode(f"{KEY_ID}:{SECRET}".encode()).decode()
        return self.headers.get("Authorization") == expected
    def do_POST(self):
        body = json.loads(self.rfile.read(int(self.headers.get("Content-Length") or 0)) or b"{}")
        if self.path == "/v1/orders":
            if not self.authed(): return self.reply(401, {"error": {"description": "auth"}})
            oid = f"order_STUB{RUN}{next(ids):04d}"
            orders[oid] = {"id": oid, "entity": "order", "amount": body["amount"], "currency": body["currency"], "status": "created"}
            return self.reply(200, orders[oid])
        if self.path == "/__pay":  # simulates the customer completing Razorpay's checkout
            oid, outcome = body["order_id"], body.get("outcome", "captured")
            pid = f"pay_STUB{RUN}{next(ids):04d}"
            payments[pid] = {"id": pid, "entity": "payment", "order_id": oid, "amount": orders[oid]["amount"], "currency": orders[oid]["currency"],
                             "status": outcome, "error_description": "Card declined by the issuing bank." if outcome == "failed" else None}
            if outcome == "failed":
                return self.reply(200, {"error": "Card declined by the issuing bank.", "payment_id": pid})
            sig = hmac.new(SECRET.encode(), f"{oid}|{pid}".encode(), hashlib.sha256).hexdigest()
            return self.reply(200, {"razorpay_order_id": oid, "razorpay_payment_id": pid, "razorpay_signature": sig})
        self.reply(404, {"error": {"description": "not found"}})
    def do_GET(self):
        if self.path.startswith("/v1/payments/"):
            if not self.authed(): return self.reply(401, {"error": {"description": "auth"}})
            p = payments.get(self.path.rsplit("/", 1)[1])
            return self.reply(200, p) if p else self.reply(400, {"error": {"description": "The id provided does not exist"}})
        self.reply(404, {})

ThreadingHTTPServer(("127.0.0.1", 8770), H).serve_forever()

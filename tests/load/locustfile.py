from locust import HttpUser, task, between
import uuid

class EventParticipantUser(HttpUser):
    """
    Realistic multi-round workload for Operation Doomsday (for teams using Python Locust).
    Seed staging users load001..load420 with LoadPass#2026! (or set LOAD_PASSWORD env).
    """
    wait_time = between(2, 5)
    user_seq = 0

    def on_start(self):
        EventParticipantUser.user_seq += 1
        idx = ((EventParticipantUser.user_seq - 1) % 350) + 1
        username = f"load{idx:03d}"
        res = self.client.post("/api/v1/auth/login", json={
            "username": username,
            "password": "LoadPass#2026!"
        })
        if res.status_code == 200:
            self.csrf = res.json().get("csrfToken", "")
        else:
            self.csrf = ""

    @task(5)
    def poll_event_state(self):
        self.client.get("/api/v1/event/state")

    @task(2)
    def poll_display_pulse(self):
        self.client.get("/api/v1/event/display-pulse")

    @task(2)
    def sync_server_time(self):
        self.client.get("/api/v1/time")

    @task(1)
    def view_round3_dossiers(self):
        self.client.get("/api/v1/round3/dossiers")

    @task(1)
    def submit_r1_once_idempotent(self):
        headers = {"X-CSRF-Token": self.csrf, "Idempotency-Key": str(uuid.uuid4())}
        # Expects 201 first time, 409 or 403 once locked / inactive
        with self.client.post(
            "/api/v1/round1/submission",
            json={"promptText": "Neon arc reactor glowing under rainfall in Stark tower"},
            headers=headers,
            catch_response=True,
        ) as resp:
            if resp.status_code in (200, 201, 403, 409):
                resp.success()

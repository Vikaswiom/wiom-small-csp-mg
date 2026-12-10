#!/usr/bin/env python3
"""Small-CSP MG (₹7,500 guarantee) — refresh data.json for the per-CSP progress page.

Rules (Mukul, 10 Dec 2026):
  - day 1 = the moment the CSP accepts; window = 30 days
  - booking given = a booking (OBJECT_ID) that reached AWAITING_CSP_ACCEPTANCE for this CSP inside the window,
    counted once per CSP even if offered again; a booking offered to several CSPs counts for each of them
  - install = this CSP's own candidate for that booking has INSTALLATION_COMPLETED_AT, up to the end of day 33
  - pass = installs >= ceil(0.6 x bookings) and bookings >= 5; exactly 60 % passes
  - top-up: if passed and install earnings < ₹7,500, pay the difference; payout on day 34
  - install earnings = installs x the CSP's current per-install rate
    (INSTALL_VERIFICATIONS.PAYOUT_AMOUNT_RS, latest row; ₹750 Dominance / ₹300)

Inputs : cohort.csv (csp_id) · acceptance register = $ACCEPT_CSV_URL (published Google Sheet CSV) or accepted.csv
         columns csp_id, accepted_at ("YYYY-MM-DD HH:MM" IST, or "YYYY-MM-DD" = start of that day), source
Secret : METABASE_API_KEY (env) — or, locally on the Mac, the Keychain item wiom-metabase-api-key
Output : data.json  (no names, phones or customer data — CSP ids and counts only)
"""
import csv, io, json, math, os, subprocess, sys, urllib.request
from datetime import datetime, timedelta, timezone

IST = timezone(timedelta(hours=5, minutes=30))
WINDOW_DAYS, GRACE_DAYS, PAYOUT_DAY = 30, 3, 34
TARGET, MIN_BOOKINGS, GUARANTEE = 0.6, 5, 7500
OFFER_LAST_DAY = os.environ.get("OFFER_LAST_DAY", "2026-12-13")
OFFER_START = os.environ.get("OFFER_START", "2026-12-11 11:00")   # IST, when the opt-in goes live
HERE = os.path.dirname(os.path.abspath(__file__))


def api_key():
    k = os.environ.get("METABASE_API_KEY", "").strip()
    if k:
        return k
    return subprocess.run(["security", "find-generic-password", "-s", "wiom-metabase-api-key", "-w"],
                          capture_output=True, text=True).stdout.strip()


def query(sql):
    req = urllib.request.Request(
        "https://metabase.wiom.in/api/dataset",
        data=json.dumps({"database": 113, "type": "native", "native": {"query": sql}}).encode(),
        headers={"x-api-key": api_key(), "Content-Type": "application/json"})
    d = json.load(urllib.request.urlopen(req, timeout=300))
    if d.get("error"):
        sys.exit("Metabase error: " + str(d["error"])[:400])
    cols = [c["name"].lower() for c in d["data"]["cols"]]
    return [dict(zip(cols, r)) for r in d["data"]["rows"]]


def read_csv(text):
    return [{k.strip().lower(): (v or "").strip() for k, v in r.items()} for r in csv.DictReader(io.StringIO(text))]


def load_acceptances(cohort):
    url = os.environ.get("ACCEPT_CSV_URL", "").strip()
    if url:
        text = urllib.request.urlopen(url, timeout=60).read().decode("utf-8")
    else:
        text = open(os.path.join(HERE, os.environ.get("ACCEPT_FILE", "accepted.csv")), encoding="utf-8").read()
    acc = {}
    for r in read_csv(text):
        cid, raw = r.get("csp_id", ""), r.get("accepted_at", "")
        if cid not in cohort or not raw:
            continue
        try:
            t = datetime.strptime(raw[:16], "%Y-%m-%d %H:%M") if len(raw) > 10 else datetime.strptime(raw[:10], "%Y-%m-%d")
        except ValueError:
            print("skip bad date", cid, raw)
            continue
        t = t.replace(tzinfo=IST)
        if cid not in acc or t < acc[cid]["t"]:          # first acceptance wins
            acc[cid] = {"t": t, "source": r.get("source", "") or "app"}
    return acc


def counts(rows, id_list):
    """Bookings given and installs per (window kind, CSP). Same booking rules as the programme."""
    if not rows:
        return []
    wv = ",".join("('%s','%s','%s'::TIMESTAMP_TZ,'%s'::TIMESTAMP_TZ,'%s'::TIMESTAMP_TZ)" % (
        k, c, iso(a), iso(b), iso(g)) for k, c, a, b, g in rows)
    return query("""
        WITH w(k, csp, s, e, g) AS (SELECT * FROM VALUES %s),
        c AS (SELECT EXECUTION_CANDIDATE_ID x, MAX_BY(CSP_ID, UPDATED_AT) csp, MAX_BY(OBJECT_ID, UPDATED_AT) obj,
                     MAX(INSTALLATION_COMPLETED_AT) done
              FROM PROD_DB.CSP_TAS_SERVICE_CSP_TAS_SERVICE.INSTALL_EXECUTION_CANDIDATES
              WHERE _FIVETRAN_ACTIVE = TRUE AND CSP_ID IN (%s) GROUP BY 1),
        o AS (SELECT EXECUTION_CANDIDATE_ID x, MIN(OCCURRED_AT) t
              FROM PROD_DB.CSP_TAS_SERVICE_CSP_TAS_SERVICE.INSTALL_STATE_TRANSITION_LOG
              WHERE TO_STATE = 'AWAITING_CSP_ACCEPTANCE' AND FROM_STATE <> 'AWAITING_CSP_ACCEPTANCE'
                AND OCCURRED_AT >= DATEADD(day, -1, (SELECT MIN(s) FROM w)) GROUP BY 1),
        b AS (SELECT w.k, c.csp, c.obj, MIN(c.done) done, MIN(w.g) g, MIN(w.e) e
              FROM c JOIN o ON o.x = c.x JOIN w ON w.csp = c.csp
              WHERE o.t >= w.s AND o.t < w.e GROUP BY 1, 2, 3)
        SELECT k, csp, COUNT(*) bookings,
               COUNT_IF(done IS NOT NULL AND done < g) installs,
               COUNT_IF(done IS NOT NULL AND done < e) installs_in_30
        FROM b GROUP BY 1, 2""" % (wv, id_list))


def iso(t):
    return t.strftime("%Y-%m-%d %H:%M:%S %z")


def main():
    cohort = [r["csp_id"] for r in read_csv(open(os.path.join(HERE, "cohort.csv"), encoding="utf-8").read())]
    ids = set(cohort)
    acc = load_acceptances(ids)
    now = datetime.now(IST)

    win = {}
    for cid, a in acc.items():
        start = a["t"]
        day1 = start.replace(hour=0, minute=0, second=0, microsecond=0)
        end = day1 + timedelta(days=WINDOW_DAYS)                    # exclusive: start of day 31
        grace_end = day1 + timedelta(days=WINDOW_DAYS + GRACE_DAYS)  # exclusive: start of day 34
        win[cid] = dict(start=start, day1=day1, end=end, grace_end=grace_end,
                        payout=day1 + timedelta(days=PAYOUT_DAY - 1))

    stats, rates = {}, {}
    id_list = ",".join("'%s'" % c for c in cohort)
    for r in query("""
        SELECT CSP_ID, PAYOUT_AMOUNT_RS FROM PROD_DB.CSP_RECHARGE_AUTOMATION_SERVICE_PUBLIC.INSTALL_VERIFICATIONS
        WHERE COALESCE(_FIVETRAN_ACTIVE, TRUE) AND CSP_ID IN (%s)
        QUALIFY ROW_NUMBER() OVER (PARTITION BY CSP_ID ORDER BY CREATED_AT DESC) = 1""" % id_list):
        rates[r["csp_id"]] = int(r["payout_amount_rs"] or 0)

    # windows: "win" = each accepter's own 30 days; "base" = the 30 days before their start
    # (non-accepters: before the offer opened); "same" = non-accepters from the offer opening to now
    offer_start = datetime.strptime(OFFER_START, "%Y-%m-%d %H:%M").replace(tzinfo=IST)
    rows = []
    for cid in cohort:
        s0 = win[cid]["start"] if cid in win else offer_start
        rows.append(("base", cid, s0 - timedelta(days=WINDOW_DAYS), s0, min(s0 + timedelta(days=GRACE_DAYS), max(now, s0))))
        if cid in win:
            w = win[cid]
            rows.append(("win", cid, w["start"], w["end"], w["grace_end"]))
        elif now > offer_start:
            rows.append(("same", cid, offer_start, now, now))
    for r in counts(rows, id_list):
        stats.setdefault(r["k"], {})[r["csp"]] = r

    def base_of(cid):
        b = stats.get("base", {}).get(cid, {})
        bb, bi = int(b.get("bookings") or 0), int(b.get("installs") or 0)
        return {"base_bookings": bb, "base_installs": bi, "base_pct": round(100.0 * bi / bb) if bb else 0,
                "base_hit60": bb >= MIN_BOOKINGS and bi >= math.ceil(TARGET * bb)}

    out = {}
    for cid in cohort:
        rate = rates.get(cid, 0)
        if cid not in win:
            sm = stats.get("same", {}).get(cid, {})
            out[cid] = {"status": "not_accepted", "rate": rate,
                        "bookings": int(sm.get("bookings") or 0), "installs": int(sm.get("installs") or 0)}
            out[cid].update(base_of(cid))
            continue
        w, s = win[cid], stats.get("win", {}).get(cid, {})
        bk, ins = int(s.get("bookings") or 0), int(s.get("installs") or 0)
        need_total = math.ceil(TARGET * bk) if bk else 0
        need_more = max(0, need_total - ins)
        earnings = ins * rate
        day_no = (now - w["day1"]).days + 1
        if now < w["end"]:
            phase = "running"
        elif now < w["grace_end"]:
            phase = "grace"
        else:
            phase = "closed"
        passed = bk >= MIN_BOOKINGS and ins >= need_total
        out[cid] = {
            "status": "accepted", "source": acc[cid]["source"], "phase": phase,
            "accepted_at": w["start"].strftime("%Y-%m-%d %H:%M"),
            "day1": w["day1"].strftime("%Y-%m-%d"),
            "last_day": (w["end"] - timedelta(days=1)).strftime("%Y-%m-%d"),
            "grace_last_day": (w["grace_end"] - timedelta(days=1)).strftime("%Y-%m-%d"),
            "payout_day": w["payout"].strftime("%Y-%m-%d"),
            "day_no": min(day_no, WINDOW_DAYS), "days_left": max(0, WINDOW_DAYS - day_no + 1) if phase == "running" else 0,
            "bookings": bk, "installs": ins, "need_total": need_total, "need_more": need_more,
            "pct": round(100.0 * ins / bk) if bk else 0,
            "min_bookings_met": bk >= MIN_BOOKINGS, "bookings_short": max(0, MIN_BOOKINGS - bk),
            "rate": rate, "earnings": earnings, "passed_so_far": passed,
            "topup_if_passed_now": max(0, GUARANTEE - earnings) if passed else None,
        }
        out[cid].update(base_of(cid))
    data = {"updated_at": now.strftime("%Y-%m-%d %H:%M"), "offer_last_day": OFFER_LAST_DAY,
            "rules": {"window_days": WINDOW_DAYS, "grace_days": GRACE_DAYS, "payout_day": PAYOUT_DAY,
                      "target": TARGET, "min_bookings": MIN_BOOKINGS, "guarantee": GUARANTEE},
            "csps": out}
    path = os.path.join(HERE, os.environ.get("OUT_FILE", "data.json"))
    json.dump(data, open(path, "w", encoding="utf-8"), ensure_ascii=False, indent=1, sort_keys=True)
    cols = ["csp_id", "status", "source", "accepted_at", "phase", "day_no", "rate", "base_bookings", "base_installs",
            "base_pct", "base_hit60", "bookings", "installs", "pct", "need_total", "need_more", "passed_so_far",
            "earnings", "topup_if_passed_now", "payout_day", "updated_at"]
    with open(os.path.join(HERE, os.environ.get("CSV_FILE", "status.csv")), "w", newline="", encoding="utf-8") as f:
        wr = csv.writer(f)
        wr.writerow(cols)
        for cid in cohort:
            v = dict(out[cid], csp_id=cid, updated_at=data["updated_at"])
            if v["status"] == "not_accepted":
                v["pct"] = round(100.0 * v["installs"] / v["bookings"]) if v["bookings"] else 0
            wr.writerow(["" if v.get(c) is None else v.get(c) for c in cols])
    n_acc = sum(1 for v in out.values() if v["status"] == "accepted")
    print("wrote %s · %d CSPs · %d accepted · rates for %d" % (path, len(out), n_acc, len(rates)))


if __name__ == "__main__":
    main()

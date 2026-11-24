package com.conner.fps.game;

import com.conner.fps.net.GameClient;
import com.conner.fps.util.Json;
import org.joml.Vector3f;

import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;

/**
 * Client-side view of a PvP match: who's in it, scores, our own hitpoints,
 * and how each server message changes them (port of the web client's
 * handleServerMessage). Effects that belong to the game itself -- teleporting
 * the player, hit feedback, ammo/reload sync -- go out through {@link Hooks}.
 */
public final class PvpSession {
    public static final int MAX_HP = 100;
    /** Remote avatars are centered this far below the reported eye position. */
    public static final float EYE_OFFSET = 0.9f;

    public static final class Remote {
        public final Vector3f position = new Vector3f(0, 1.7f - EYE_OFFSET, 0);
        public final Vector3f target = new Vector3f(0, 1.7f - EYE_OFFSET, 0);
        public float yaw, targetYaw;
        public String name;
        public int kills;
        public boolean alive = true;
        public int team = -1; // 0/1 in Domination rooms, -1 (no team) everywhere else
        // Locomotion animation (see EnemyModel.render and interpolate() below): a smoothed
        // horizontal speed estimate and yaw turn rate (derived from how fast the eased position/yaw
        // above are actually moving, since the server only reports position, not velocity), and an
        // accumulating walk-cycle phase that advances with distance covered so stride rate matches
        // how fast the avatar is actually moving rather than just ticking at a fixed cadence.
        public float animSpeed;
        public float turnRate;
        public float walkPhase;
        final Vector3f lastPosition = new Vector3f(position);
    }

    public interface Hooks {
        void teleport(float x, float y, float z);
        void hitFeedback();
        void ammo(int weapon, int rounds);
        void reload(int weapon, int durationMs);
        void died();
        void respawned(float x, float y, float z);
        void portalTeleport(float x, float y, float z);
        void banner(String text);
        void hideBanner();
    }

    /** One Domination control point's last-known state, from the server's zoneUpdate. */
    public static final class ZoneInfo {
        public final String id;
        public int owner; // -1 = neutral
        public double progress;
        public boolean contested;

        ZoneInfo(String id) {
            this.id = id;
        }
    }

    private final GameClient client;
    private final String playerName;
    public final Map<Integer, Remote> remotes = new LinkedHashMap<>();
    public int myId = -1;
    public int killLimit = 10;
    public int myKills = 0;
    public int myHp = MAX_HP;
    public boolean dead = false;
    public String roomCode = "";
    /** The map this room is played on, from the welcome message (null until then). */
    public String mapId;
    public boolean roomPublic = true;
    /** Set when the server refused the join (unknown/full room); the game returns to the setup screen. */
    public String joinError = null;

    // Domination (see also Hud): "ffa" everywhere outside a Domination room, set from welcome.gameMode.
    // myTeam/teamScoreA/teamScoreB/zones are likewise FFA-inert (-1 / 0 / 0 / empty).
    public String gameMode = "ffa";
    public int myTeam = -1;
    public double teamScoreA = 0, teamScoreB = 0;
    public final Map<String, ZoneInfo> zones = new LinkedHashMap<>();

    public PvpSession(GameClient client, String playerName) {
        this.client = client;
        this.playerName = playerName;
    }

    public GameClient client() {
        return client;
    }

    public String statusText() {
        if (client.isConnected() && myId >= 0) {
            return "Connected as " + playerName + (roomPublic ? "" : " - private room " + roomCode + ", share the code");
        }
        return client.status();
    }

    private Remote ensure(int id, String name) {
        return ensure(id, name, -1);
    }

    private Remote ensure(int id, String name, int team) {
        Remote r = remotes.computeIfAbsent(id, k -> {
            Remote nr = new Remote();
            nr.name = "Player" + k;
            return nr;
        });
        if (name != null) r.name = name;
        if (team >= 0) r.team = team;
        return r;
    }

    /** Drains and applies everything the server has sent since the last frame. */
    public void poll(Hooks hooks) {
        Map<String, Object> msg;
        while ((msg = client.poll()) != null) handle(msg, hooks);
    }

    /** Feeds a synthetic server message through the normal handler (self-test only). */
    public void injectForTest(Map<String, Object> msg, Hooks hooks) {
        handle(msg, hooks);
    }

    private static int i(Object o) {
        return (int) Json.num(o, -1);
    }

    private static float[] pos(Object o) {
        return Json.floats(o);
    }

    private void handle(Map<String, Object> msg, Hooks hooks) {
        Object type = msg.get("type");
        if (!(type instanceof String)) return;
        switch ((String) type) {
            case "correct": {
                if (!dead) {
                    float[] p = pos(msg.get("pos"));
                    hooks.teleport(p[0], p[1], p[2]);
                }
                break;
            }
            case "welcome": {
                myId = i(msg.get("id"));
                killLimit = (int) Json.num(msg.get("killLimit"), 10);
                gameMode = "domination".equals(msg.get("gameMode")) ? "domination" : "ffa";
                myTeam = (int) Json.num(msg.get("team"), -1);
                teamScoreA = 0;
                teamScoreB = 0;
                zones.clear();
                if (msg.get("room") instanceof String) roomCode = (String) msg.get("room");
                mapId = msg.get("map") instanceof String ? (String) msg.get("map") : "arena";
                roomPublic = !Boolean.FALSE.equals(msg.get("roomPublic"));
                if (msg.get("pos") != null) {
                    float[] p = pos(msg.get("pos"));
                    hooks.teleport(p[0], p[1], p[2]);
                }
                for (Object o : Json.list(msg.get("players"))) {
                    Map<String, Object> pl = Json.obj(o);
                    Remote r = ensure(i(pl.get("id")), (String) pl.get("name"), (int) Json.num(pl.get("team"), -1));
                    r.kills = i(pl.get("kills"));
                    float[] p = pos(pl.get("pos"));
                    r.target.set(p[0], p[1] - EYE_OFFSET, p[2]);
                    r.position.set(r.target);
                    r.targetYaw = -(float) Json.num(pl.get("yaw"), 0);
                    r.yaw = r.targetYaw;
                }
                break;
            }
            case "error": {
                joinError = msg.get("reason") instanceof String ? (String) msg.get("reason") : "Couldn't join that room";
                break;
            }
            case "playerJoined": {
                if (i(msg.get("id")) != myId) ensure(i(msg.get("id")), (String) msg.get("name"), (int) Json.num(msg.get("team"), -1));
                break;
            }
            case "zoneUpdate": {
                for (Object o : Json.list(msg.get("zones"))) {
                    Map<String, Object> z = Json.obj(o);
                    String id = (String) z.get("id");
                    ZoneInfo zi = zones.computeIfAbsent(id, ZoneInfo::new);
                    zi.owner = (int) Json.num(z.get("owner"), -1);
                    zi.progress = Json.num(z.get("progress"), 0);
                    zi.contested = Boolean.TRUE.equals(z.get("contested"));
                }
                Object scores = msg.get("scores");
                if (scores instanceof Map) {
                    Map<String, Object> s = Json.obj(scores);
                    teamScoreA = Json.num(s.get("teamA"), teamScoreA);
                    teamScoreB = Json.num(s.get("teamB"), teamScoreB);
                }
                break;
            }
            case "playerLeft": {
                remotes.remove(i(msg.get("id")));
                break;
            }
            case "state": {
                int id = i(msg.get("id"));
                if (id == myId) break;
                Remote r = ensure(id, null);
                float[] p = pos(msg.get("pos"));
                r.target.set(p[0], p[1] - EYE_OFFSET, p[2]);
                r.targetYaw = -(float) Json.num(msg.get("yaw"), 0);
                break;
            }
            case "damage": {
                // Every landed hit, fatal or not, gives the shooter a hit marker/tick.
                if (i(msg.get("shooterId")) == myId) hooks.hitFeedback();
                if (i(msg.get("victimId")) == myId) myHp = i(msg.get("victimHp"));
                break;
            }
            case "ammo": {
                if (msg.get("weapon") instanceof Number && msg.get("ammo") instanceof Number) {
                    hooks.ammo(i(msg.get("weapon")), i(msg.get("ammo")));
                }
                break;
            }
            case "reload": {
                if (msg.get("weapon") instanceof Number) hooks.reload(i(msg.get("weapon")), (int) Json.num(msg.get("durationMs"), 0));
                break;
            }
            case "kill": {
                int shooter = i(msg.get("shooterId")), victim = i(msg.get("victimId"));
                if (shooter == myId) myKills = i(msg.get("shooterKills"));
                else {
                    Remote r = remotes.get(shooter);
                    if (r != null) r.kills = i(msg.get("shooterKills"));
                }
                if (victim == myId) {
                    dead = true;
                    hooks.died();
                } else {
                    Remote r = remotes.get(victim);
                    if (r != null) r.alive = false;
                }
                break;
            }
            case "respawn": {
                int id = i(msg.get("id"));
                float[] p = pos(msg.get("pos"));
                if (id == myId) {
                    myHp = msg.get("hp") instanceof Number ? i(msg.get("hp")) : MAX_HP;
                    dead = false;
                    hooks.respawned(p[0], p[1], p[2]);
                } else {
                    Remote r = remotes.get(id);
                    if (r != null) {
                        r.alive = true;
                        r.target.set(p[0], p[1] - EYE_OFFSET, p[2]);
                        r.position.set(r.target);
                    }
                }
                break;
            }
            // A portal: the server's own authoritative version of a teleport the client already
            // predicted on contact (see Player.update -> World.portalAt). Deliberately its own
            // message rather than "correct" -- this isn't an error correction, so it shouldn't
            // count as one (self-tests assert zero corrections during ordinary movement).
            case "teleport": {
                int id = i(msg.get("id"));
                float[] p = pos(msg.get("pos"));
                if (id == myId) {
                    hooks.portalTeleport(p[0], p[1], p[2]);
                } else {
                    Remote r = remotes.get(id);
                    if (r != null) {
                        r.target.set(p[0], p[1] - EYE_OFFSET, p[2]);
                        r.position.set(r.target);
                    }
                }
                break;
            }
            case "matchOver": {
                if ("domination".equals(msg.get("mode"))) {
                    int winningTeam = i(msg.get("winningTeam"));
                    boolean won = winningTeam == myTeam;
                    String teamName = winningTeam == 0 ? "Team A" : "Team B";
                    String reasonText = "timeLimit".equals(msg.get("reason")) ? "time limit" : "score limit";
                    Map<String, Object> scores = msg.get("scores") instanceof Map ? Json.obj(msg.get("scores")) : Map.of();
                    hooks.banner((won ? "YOU WIN" : teamName.toUpperCase() + " WINS") + "! (" + reasonText + " — "
                            + (int) Json.num(scores.get("teamA"), 0) + " to " + (int) Json.num(scores.get("teamB"), 0) + ")");
                    break;
                }
                boolean won = i(msg.get("winnerId")) == myId;
                int score = i(msg.get("score"));
                hooks.banner(won ? "YOU WIN! (" + score + " kills)" : msg.get("winnerName") + " WINS! (" + score + " kills)");
                break;
            }
            case "matchReset": {
                myKills = 0;
                for (Remote r : remotes.values()) r.kills = 0;
                if ("domination".equals(msg.get("mode"))) {
                    teamScoreA = 0;
                    teamScoreB = 0;
                    for (ZoneInfo z : zones.values()) {
                        z.owner = -1;
                        z.progress = 0;
                        z.contested = false;
                    }
                }
                hooks.hideBanner();
                break;
            }
            default:
                break;
        }
    }

    // How many radians of walk-cycle phase one meter of covered ground advances -- tuned so a
    // normal walk reads as a walk and a full sprint reads as a run, not a frantic blur or a slide.
    private static final float STRIDE_RATE = 2.3f;
    // Smoothing time constant (seconds) for the speed/turn-rate estimates below: short enough to
    // feel responsive, long enough that one noisy network update doesn't make the limbs twitch.
    private static final float ANIM_SMOOTHING = 0.12f;

    /** Eases remote avatars toward their last reported spot (frame-rate independent version of the web client's lerp). */
    public void interpolate(float dt) {
        float t = 1f - (float) Math.pow(0.75, dt * 60.0);
        for (Remote r : remotes.values()) {
            r.position.lerp(r.target, t);
            float diff = ((r.targetYaw - r.yaw + (float) Math.PI) % (float) (Math.PI * 2)) - (float) Math.PI;
            if (diff < -Math.PI) diff += (float) (Math.PI * 2);
            r.yaw += diff * t;

            if (dt > 1e-4f) {
                float dx = r.position.x - r.lastPosition.x, dz = r.position.z - r.lastPosition.z;
                float instSpeed = (float) Math.hypot(dx, dz) / dt;
                float instTurnRate = diff * t / dt;
                float st = 1f - (float) Math.exp(-dt / ANIM_SMOOTHING);
                r.animSpeed += (instSpeed - r.animSpeed) * st;
                r.turnRate += (instTurnRate - r.turnRate) * st;
            }
            r.lastPosition.set(r.position);
            r.walkPhase += r.animSpeed * dt * STRIDE_RATE;
        }
    }

    /** Scoreboard rows sorted by kills, You first on ties. */
    public List<String[]> scoreboard() {
        java.util.ArrayList<String[]> rows = new java.util.ArrayList<>();
        rows.add(new String[]{"You", String.valueOf(myKills)});
        for (Remote r : remotes.values()) rows.add(new String[]{r.name, String.valueOf(r.kills)});
        rows.sort((a, b) -> Integer.parseInt(b[1]) - Integer.parseInt(a[1]));
        return rows;
    }

    /**
     * Domination HUD rows: team scores (your own team marked) plus one line per control point
     * showing its owner/contested state. Plain text, same shape as the web client's renderTeamScore --
     * graphics owns the eventual visual pass.
     */
    public List<String> teamScoreboard() {
        java.util.ArrayList<String> rows = new java.util.ArrayList<>();
        rows.add("Team A" + (myTeam == 0 ? " (you)" : "") + ": " + Math.round(teamScoreA));
        rows.add("Team B" + (myTeam == 1 ? " (you)" : "") + ": " + Math.round(teamScoreB));
        for (ZoneInfo z : zones.values()) {
            String owner = z.owner == 0 ? "Team A" : z.owner == 1 ? "Team B" : "Neutral";
            String status = z.contested ? " (contested)" : z.progress > 0 ? " (capturing " + Math.round(z.progress * 100) + "%)" : "";
            rows.add(z.id + ": " + owner + status);
        }
        return rows;
    }
}

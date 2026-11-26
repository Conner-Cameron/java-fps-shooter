package com.conner.fps.render;

import com.conner.fps.engine.Shader;
import org.joml.Matrix3f;
import org.joml.Matrix4f;
import org.joml.Vector3f;

/**
 * Draws a blocky humanoid "generic enemy" -- boots, legs, torso, shoulder
 * plates, arms, hands, and a head -- built entirely from the same unit
 * CubeMesh used for everything else in the scene, now lit and textured
 * instead of flat-colored. A real (if simple) walk cycle -- opposite-phase
 * arm/leg swing whose amplitude tracks the avatar's own smoothed horizontal
 * speed (see PvpSession.Remote/.interpolate), plus a forward lean while
 * moving and a bank into turns -- is layered on top of the target's own
 * bob/wander (see {@link com.conner.fps.world.Target}) so a remote player
 * reads as running or standing rather than gliding, without needing an
 * actual model file or animation rig.
 */
public final class EnemyModel {
    /** Neutral FFA tint -- unchanged default for every call that doesn't pass a team color. */
    public static final float[] ARMOR_COLOR = {0.62f, 0.64f, 0.68f};
    public static final float[] TRIM_COLOR = {0.12f, 0.12f, 0.14f};
    // Same hues as the web client's TEAM_COLORS (game.js).
    public static final float[][] TEAM_ARMOR_COLOR = {{0.23f, 0.44f, 0.66f}, {0.79f, 0.48f, 0.12f}};
    public static final float[][] TEAM_TRIM_COLOR = {{0.08f, 0.20f, 0.36f}, {0.48f, 0.29f, 0.07f}};
    private static final float[] HEAD_COLOR = {0.92f, 0.15f, 0.15f};

    // Swing amplitude (radians) ramps up to these maxima as moveSpeed approaches REFERENCE_SPEED
    // (roughly a full sprint) -- at a dead stop it's zero, so idle vs. moving is just this fading
    // out/in smoothly rather than a hard switch between two poses.
    private static final float MAX_ARM_SWING = 0.95f;
    private static final float MAX_LEG_SWING = 0.75f;
    private static final float REFERENCE_SPEED = 9.5f;
    // A gentle forward lean while moving (more at speed) and a bank into turns (from the avatar's
    // own yaw turn rate) -- small, stylized amounts that read as motion without looking broken on a
    // blocky model.
    private static final float MAX_FORWARD_LEAN = 0.10f;
    private static final float MAX_TURN_BANK = 0.16f;
    private static final float TURN_RATE_FOR_MAX_BANK = 3.2f; // rad/s yaw rate that maxes out the bank

    private EnemyModel() {
    }

    /** A brightened tint of {@code c} (toward white by 55%) -- mirrors the web client's
     * playerModel.js brighten(), used for the chest badge below so Domination's team colors get a
     * third, higher-contrast tone without adding a new parameter to render(). */
    private static float[] accentOf(float[] c) {
        return new float[]{c[0] + (1f - c[0]) * 0.55f, c[1] + (1f - c[1]) * 0.55f, c[2] + (1f - c[2]) * 0.55f};
    }

    /**
     * @param surfaceShader the PBR surface shader (surface_fragment.glsl); the body (armor + trim)
     *                      now draws through it with armorNormal/armorArm bound, same treatment as
     *                      the terrain and the rifle/SMG skins. The head stays on sceneShader, flat
     *                      and solidly red -- it's a deliberate "shoot here" marker, not a surface.
     * @param moveSpeed smoothed horizontal speed estimate (m/s), drives swing amplitude and lean
     * @param walkPhase accumulating stride phase (advances with distance covered, not just time --
     *                  see PvpSession.interpolate), drives the swing's own sine
     * @param turnRate  smoothed yaw turn rate (rad/s), drives the bank-into-turn lean
     * @param armorColor/trimColor tint for the PBR-textured body (torso/shoulders/limbs) -- pass
     *                  ARMOR_COLOR/TRIM_COLOR for the neutral FFA look, or TEAM_ARMOR_COLOR[team]/
     *                  TEAM_TRIM_COLOR[team] in a Domination match. The head stays HEAD_COLOR always.
     */
    public static void render(Shader sceneShader, Shader surfaceShader, CubeMesh cubeMesh,
                               Texture armorTexture, Texture armorNormal, Texture armorArm, Texture whiteTexture,
                               Texture accentTexture, Vector3f position, float yaw, float moveSpeed, float walkPhase, float turnRate,
                               float[] armorColor, float[] trimColor) {
        float speedT = Math.max(0f, Math.min(1f, moveSpeed / REFERENCE_SPEED));
        float phase = (float) Math.sin(walkPhase);
        float armSwing = phase * MAX_ARM_SWING * speedT;   // left arm; right arm (and the opposite leg) mirror it
        float legSwing = phase * MAX_LEG_SWING * speedT;   // right leg; left leg mirrors it (contralateral gait)
        float forwardLean = MAX_FORWARD_LEAN * speedT;
        float bank = Math.max(-MAX_TURN_BANK, Math.min(MAX_TURN_BANK, turnRate / TURN_RATE_FOR_MAX_BANK * MAX_TURN_BANK));

        Matrix4f base = new Matrix4f().translate(position).rotateY(yaw).rotateZ(bank).rotateX(forwardLean);

        surfaceShader.use();
        surfaceShader.setVec2("uvScale", 1f, 1f);
        surfaceShader.setFloat("cutout", 0f);
        armorTexture.bind(0);
        armorNormal.bind(1);
        armorArm.bind(2);
        whiteTexture.bind(3);

        // Torso + belt trim (unaffected by the walk cycle -- only the limbs swing)
        drawPart(surfaceShader, cubeMesh, base, 0f, 0.22f, 0f, 0.6f, 0.65f, 0.34f, armorColor);
        drawPart(surfaceShader, cubeMesh, base, 0f, -0.1f, 0f, 0.62f, 0.1f, 0.36f, trimColor);

        // Shoulder plates
        drawPart(surfaceShader, cubeMesh, base, -0.4f, 0.52f, 0f, 0.2f, 0.16f, 0.38f, trimColor);
        drawPart(surfaceShader, cubeMesh, base, 0.4f, 0.52f, 0f, 0.2f, 0.16f, 0.38f, trimColor);

        // Chest badge: a brightened tint of armorColor (see accentOf()) -- a third, higher-contrast
        // tone so Domination's team colors read at a glance and at range.
        drawPart(surfaceShader, cubeMesh, base, 0f, 0.3f, 0.175f, 0.18f, 0.1f, 0.03f, accentOf(armorColor));

        // Legs + boots, swinging about the hip, opposite phase from the matching-side arm
        drawLeg(surfaceShader, cubeMesh, base, -0.15f, -legSwing, armorColor, trimColor);
        drawLeg(surfaceShader, cubeMesh, base, 0.15f, legSwing, armorColor, trimColor);

        // Arms + hands, swinging about the shoulder, opposite phase from each other
        drawArm(surfaceShader, cubeMesh, base, -0.42f, 0.46f, armSwing, armorColor, trimColor);
        drawArm(surfaceShader, cubeMesh, base, 0.42f, 0.46f, -armSwing, armorColor, trimColor);

        // Head -- kept a solid glowing red so it still reads as "shoot here" at a glance; hand GL
        // state back to the scene shader first, same pattern as GunModels.drawBoxPbr()/drawGlb().
        sceneShader.use();
        accentTexture.bind(0);
        sceneShader.setVec2("uvScale", 1f, 1f);
        Matrix4f headModel = new Matrix4f(base)
                .translate(0f, 0.72f, 0f)
                .scale(0.36f, 0.34f, 0.36f);
        sceneShader.setMat4("model", headModel);
        sceneShader.setMat3("normalMatrix", headModel.normal(new Matrix3f()));
        sceneShader.setVec3("color", HEAD_COLOR[0], HEAD_COLOR[1], HEAD_COLOR[2]);
        cubeMesh.render();
    }

    // Hip pivot sits at the top of the leg (where it was a static box before); the leg and its boot
    // both hang below it so they swing together.
    private static final float HIP_Y = -0.15f;

    private static void drawLeg(Shader sceneShader, CubeMesh cubeMesh, Matrix4f base, float hipX, float swingAngle,
                                 float[] armorColor, float[] trimColor) {
        Matrix4f pivot = new Matrix4f(base).translate(hipX, HIP_Y, 0f).rotateX(swingAngle);

        Matrix4f legModel = new Matrix4f(pivot).translate(0f, -0.3f, 0f).scale(0.26f, 0.6f, 0.26f);
        sceneShader.setMat4("model", legModel);
        sceneShader.setMat3("normalMatrix", legModel.normal(new Matrix3f()));
        sceneShader.setVec3("color", armorColor[0], armorColor[1], armorColor[2]);
        cubeMesh.render();

        Matrix4f bootModel = new Matrix4f(pivot).translate(0f, -0.67f, 0.02f).scale(0.3f, 0.18f, 0.34f);
        sceneShader.setMat4("model", bootModel);
        sceneShader.setMat3("normalMatrix", bootModel.normal(new Matrix3f()));
        sceneShader.setVec3("color", trimColor[0], trimColor[1], trimColor[2]);
        cubeMesh.render();
    }

    private static void drawPart(Shader sceneShader, CubeMesh cubeMesh, Matrix4f base,
                                  float offsetX, float offsetY, float offsetZ,
                                  float sizeX, float sizeY, float sizeZ, float[] color) {
        Matrix4f model = new Matrix4f(base).translate(offsetX, offsetY, offsetZ).scale(sizeX, sizeY, sizeZ);
        sceneShader.setMat4("model", model);
        sceneShader.setMat3("normalMatrix", model.normal(new Matrix3f()));
        sceneShader.setVec3("color", color[0], color[1], color[2]);
        cubeMesh.render();
    }

    private static void drawArm(Shader sceneShader, CubeMesh cubeMesh, Matrix4f base,
                                 float shoulderX, float shoulderY, float swingAngle,
                                 float[] armorColor, float[] trimColor) {
        Matrix4f pivot = new Matrix4f(base).translate(shoulderX, shoulderY, 0f).rotateX(swingAngle);

        Matrix4f armModel = new Matrix4f(pivot).translate(0f, -0.25f, 0f).scale(0.18f, 0.46f, 0.18f);
        sceneShader.setMat4("model", armModel);
        sceneShader.setMat3("normalMatrix", armModel.normal(new Matrix3f()));
        sceneShader.setVec3("color", armorColor[0], armorColor[1], armorColor[2]);
        cubeMesh.render();

        Matrix4f handModel = new Matrix4f(pivot).translate(0f, -0.52f, 0f).scale(0.16f, 0.14f, 0.16f);
        sceneShader.setMat4("model", handModel);
        sceneShader.setMat3("normalMatrix", handModel.normal(new Matrix3f()));
        sceneShader.setVec3("color", trimColor[0], trimColor[1], trimColor[2]);
        cubeMesh.render();
    }
}

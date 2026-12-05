package com.conner.fps.engine;

import static org.lwjgl.glfw.GLFW.*;

/**
 * Tracks keyboard/mouse state via GLFW callbacks so the rest of the game can
 * just poll simple static state each frame. "Held" state persists; "pressed"
 * edges, the scroll wheel and typed characters are one-frame events that the
 * game clears with {@link #endFrame()}. A scripted self-test can drive the
 * game by writing to these same fields.
 */
public final class Input {
    public static final boolean[] keys = new boolean[350];
    public static final boolean[] keyPressed = new boolean[350];
    public static final boolean[] mouseButtons = new boolean[8];
    public static final boolean[] mousePressed = new boolean[8];

    // Caps how far a single cursorPosCallback sample can move the view. Mirrors the web client's
    // MAX_MOUSE_DELTA_PX (see web/game.js) -- the web port found that a browser occasionally
    // reports one mousemove with a huge movementX/Y after the main thread stalls (a GC pause, or
    // the extra collision-resolution work from sprinting into a wall while turning), snapping the
    // view to a wild, unintended direction for a frame. GLFW reports absolute cursor position
    // here rather than a raw delta, and this client computes dx/dy itself below, so this isn't the
    // identical failure mode -- but an OS/driver cursor-position glitch (e.g. a warp on
    // focus-change, or a delayed poll after any stall) could still hand this one huge (xpos -
    // lastX), and clamping it before it ever reaches mouseDeltaX/Y bounds the same worst case the
    // web client guards against, without touching normal-feel input at all. Also reused by
    // Player.look() as a second, per-frame total clamp -- see mouseDeltaX's own comment for why a
    // per-event clamp alone isn't the whole story.
    public static final double MAX_MOUSE_DELTA_PX = 150;
    // Accumulates every cursorPosCallback sample since the last resetMouseDelta() (Game's update()
    // loop drains this exactly once per frame, via Player.look(), right before resetting it) --
    // not applied to yaw/pitch directly from the callback. This already gives this client the
    // "accumulate across however many samples arrive, apply once per frame" shape the web client's
    // fix needed to add on purpose: no single rendered frame can apply more than one frame's worth
    // of accumulated mouseDeltaX/Y, no matter how many GLFW callbacks fired since the last drain.
    // Player.look() additionally clamps that per-frame total to MAX_MOUSE_DELTA_PX (see its own
    // comment) for full parity with the web client's belt-and-suspenders per-event-and-per-frame
    // clamp, even though the exact burst-of-small-events failure mode is web/browser-specific.
    public static double mouseDeltaX = 0;
    public static double mouseDeltaY = 0;
    public static double mouseX = 0; // window pixels, top-left origin (valid while the cursor is free)
    public static double mouseY = 0;
    public static double scrollY = 0;
    public static final StringBuilder typed = new StringBuilder();
    public static boolean backspacePressed = false;

    private static boolean firstMouse = true;
    private static double lastX = 0;
    private static double lastY = 0;

    private Input() {
    }

    public static void keyCallback(int key, int action) {
        if (key < 0 || key >= keys.length) return;
        if (action == GLFW_PRESS) {
            keys[key] = true;
            keyPressed[key] = true;
            if (key == GLFW_KEY_BACKSPACE) backspacePressed = true;
        } else if (action == GLFW_RELEASE) {
            keys[key] = false;
        } else if (action == GLFW_REPEAT && key == GLFW_KEY_BACKSPACE) {
            backspacePressed = true;
        }
    }

    public static void charCallback(int codepoint) {
        if (codepoint >= 32 && codepoint < 127) typed.append((char) codepoint);
    }

    public static void cursorPosCallback(double xpos, double ypos) {
        mouseX = xpos;
        mouseY = ypos;
        if (firstMouse) {
            lastX = xpos;
            lastY = ypos;
            firstMouse = false;
        }
        mouseDeltaX += Math.max(-MAX_MOUSE_DELTA_PX, Math.min(MAX_MOUSE_DELTA_PX, xpos - lastX));
        mouseDeltaY += Math.max(-MAX_MOUSE_DELTA_PX, Math.min(MAX_MOUSE_DELTA_PX, ypos - lastY));
        lastX = xpos;
        lastY = ypos;
    }

    public static void mouseButtonCallback(int button, int action) {
        if (button < 0 || button >= mouseButtons.length) return;
        if (action == GLFW_PRESS) {
            mouseButtons[button] = true;
            mousePressed[button] = true;
        } else if (action == GLFW_RELEASE) {
            mouseButtons[button] = false;
        }
    }

    public static void scrollCallback(double dy) {
        scrollY += dy;
    }

    /** Called when the cursor is captured/released so the first movement afterwards doesn't jump. */
    public static void resetMouseTracking() {
        firstMouse = true;
        mouseDeltaX = 0;
        mouseDeltaY = 0;
    }

    public static void resetMouseDelta() {
        mouseDeltaX = 0;
        mouseDeltaY = 0;
    }

    /** Clears the one-frame events; call once at the end of each frame. */
    public static void endFrame() {
        java.util.Arrays.fill(keyPressed, false);
        java.util.Arrays.fill(mousePressed, false);
        scrollY = 0;
        typed.setLength(0);
        backspacePressed = false;
    }
}

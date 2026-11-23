package com.conner.fps.render;

import java.awt.BasicStroke;
import java.awt.Color;
import java.awt.GradientPaint;
import java.awt.Graphics2D;
import java.awt.RenderingHints;
import java.awt.geom.AffineTransform;
import java.awt.geom.Ellipse2D;
import java.awt.geom.Path2D;
import java.awt.image.BufferedImage;
import java.io.IOException;
import java.io.InputStream;
import java.io.UncheckedIOException;
import java.util.Random;
import javax.imageio.ImageIO;
import java.nio.ByteBuffer;

/**
 * The web game's surface textures. Metal panels and hazard stripes are procedural (painted with
 * Java2D, same recipes as the web client). The map's ground, walls, towers, building, rocks,
 * mountains and trunks use the photo sets from web/assets/textures (Poly Haven, CC0), and the
 * tree canopies use the leaf photo (ambientCG, CC0); see {@link Surface} for the maps each carries.
 */
public final class WorldTextures {
    public final Texture metal;
    public final Texture metalNormal;
    public final Texture metalArm;
    public final Texture hazard;
    public final Texture smgSkin;
    public final Texture smgSkinNormal;
    public final Texture smgSkinArm;
    public final Texture arSkin;
    public final Texture arSkinNormal;
    public final Texture arSkinArm;
    public final Texture white;
    /** Side length of the rifle/SMG skin canvases (was 256; see SMG_PANELS/AR_PLATES comments). */
    private static final int SKIN_SIZE = 1024;
    /** Untextured surfaces (portal pads, window glass): white color, flat normal, no occlusion. */
    public final Surface plain;
    private final Texture flatNormal = solid(128, 128, 255);

    public final Surface grass;
    public final Surface concrete;
    public final Surface brushed;
    public final Surface plaster;
    public final Surface rock;
    public final Surface bark;
    public final Surface leaf;

    /** Side length of the shared metal panel texture (was 256; see paintMetalColor/paintMetalHeight). */
    private static final int METAL_SIZE = 512;

    public WorldTextures() {
        Random rnd = new Random(42);
        Texture[] metalMaps = buildSkinMaps(METAL_SIZE, rnd, WorldTextures::paintMetalColor, WorldTextures::paintMetalHeight, 0.5f);
        metal = metalMaps[0];
        metalNormal = metalMaps[1];
        metalArm = metalMaps[2];
        hazard = paint(128, rnd, WorldTextures::paintHazard);
        Texture[] smgMaps = buildSkinMaps(SKIN_SIZE, rnd, WorldTextures::paintSmgSkin, WorldTextures::paintSmgHeight, 0.55f);
        smgSkin = smgMaps[0];
        smgSkinNormal = smgMaps[1];
        smgSkinArm = smgMaps[2];
        Texture[] arMaps = buildSkinMaps(SKIN_SIZE, rnd, WorldTextures::paintArSkin, WorldTextures::paintArHeight, 0.45f);
        arSkin = arMaps[0];
        arSkinNormal = arMaps[1];
        arSkinArm = arMaps[2];
        white = TextureGenerator.white();
        plain = new Surface(white, flatNormal, white, white);
        grass = photoSet("sparse_grass", white);
        concrete = photoSet("concrete_panels", white);
        brushed = photoSet("brushed_concrete_03", white);
        plaster = photoSet("plastered_wall_02", white);
        rock = photoSet("rock_face_03", white);
        bark = photoSet("knotted_pine_bark", white);
        leaf = new Surface(photo("leaf/color.jpg"), flatNormal, white, photo("leaf/opacity.jpg"));
    }

    /** A color, normal and ARM set from web/assets/textures/<set>/. */
    private static Surface photoSet(String set, Texture noOpacity) {
        return new Surface(photo(set + "/color.jpg"), photo(set + "/normal.jpg"), photo(set + "/arm.jpg"), noOpacity);
    }

    private static Texture photo(String path) {
        try (InputStream in = WorldTextures.class.getResourceAsStream("/assets/textures/" + path)) {
            if (in == null) throw new IOException("missing texture " + path);
            return Texture.fromImage(ImageIO.read(in), true, true);
        } catch (IOException e) {
            throw new UncheckedIOException(e);
        }
    }

    private static Texture solid(int r, int g, int b) {
        ByteBuffer buf = ByteBuffer.allocateDirect(4).put((byte) r).put((byte) g).put((byte) b).put((byte) 255);
        buf.flip();
        return new Texture(1, 1, buf, false, false);
    }

    private interface Painter {
        void paint(Graphics2D g, int size, Random r);
    }

    private static Texture paint(int size, Random rnd, Painter painter) {
        return Texture.fromImage(paintImage(size, rnd, painter), true, true);
    }

    private static BufferedImage paintImage(int size, Random rnd, Painter painter) {
        BufferedImage img = new BufferedImage(size, size, BufferedImage.TYPE_INT_ARGB);
        Graphics2D g = img.createGraphics();
        g.setRenderingHint(RenderingHints.KEY_ANTIALIASING, RenderingHints.VALUE_ANTIALIAS_ON);
        painter.paint(g, size, rnd);
        g.dispose();
        return img;
    }

    /**
     * Mirrors web/js/textures.js's buildSkinMaps(): paints the color pass and a grayscale "height"
     * pass with the same panel/seam artwork, then derives a tangent-space normal map (emboss) and
     * an ARM-style map (R = AO, G = roughness, B = 0) from the height pass. Returns {color, normal, arm}.
     */
    private static Texture[] buildSkinMaps(int size, Random rnd, Painter paintColor, Painter paintHeight, float baseRoughness) {
        BufferedImage color = paintImage(size, rnd, paintColor);
        BufferedImage height = paintImage(size, rnd, paintHeight);
        BufferedImage normal = deriveNormal(height, 2.4f);
        BufferedImage arm = deriveArm(height, baseRoughness);
        return new Texture[]{
            Texture.fromImage(color, true, true),
            Texture.fromImage(normal, true, true),
            Texture.fromImage(arm, true, true)
        };
    }

    private static float heightAt(BufferedImage height, int x, int y, int size) {
        int xi = ((x % size) + size) % size;
        int yi = ((y % size) + size) % size;
        return (height.getRGB(xi, yi) & 0xFF) / 255f; // painted gray: r == g == b
    }

    private static BufferedImage deriveNormal(BufferedImage height, float strength) {
        int size = height.getWidth();
        BufferedImage out = new BufferedImage(size, size, BufferedImage.TYPE_INT_ARGB);
        for (int y = 0; y < size; y++) {
            for (int x = 0; x < size; x++) {
                float dx = (heightAt(height, x + 1, y, size) - heightAt(height, x - 1, y, size)) * strength;
                float dy = (heightAt(height, x, y + 1, size) - heightAt(height, x, y - 1, size)) * strength;
                float nx = -dx, ny = -dy, nz = 1f;
                float invLen = (float) (1.0 / Math.sqrt(nx * nx + ny * ny + nz * nz));
                nx *= invLen; ny *= invLen; nz *= invLen;
                int r = clampByte((nx * 0.5f + 0.5f) * 255f);
                int g = clampByte((ny * 0.5f + 0.5f) * 255f);
                int b = clampByte((nz * 0.5f + 0.5f) * 255f);
                out.setRGB(x, y, 0xFF000000 | (r << 16) | (g << 8) | b);
            }
        }
        return out;
    }

    private static BufferedImage deriveArm(BufferedImage height, float baseRoughness) {
        int size = height.getWidth();
        BufferedImage out = new BufferedImage(size, size, BufferedImage.TYPE_INT_ARGB);
        for (int y = 0; y < size; y++) {
            for (int x = 0; x < size; x++) {
                float h = heightAt(height, x, y, size);
                float ao = 0.55f + h * 0.45f;
                float rough = Math.max(0.05f, Math.min(1f, baseRoughness - (h - 0.5f) * 0.3f));
                int r = clampByte(ao * 255f);
                int g = clampByte(rough * 255f);
                out.setRGB(x, y, 0xFF000000 | (r << 16) | (g << 8));
            }
        }
        return out;
    }

    private static int clampByte(float v) {
        return Math.max(0, Math.min(255, Math.round(v)));
    }

    private static Color rgba(int r, int g, int b, double a) {
        return new Color(clamp(r), clamp(g), clamp(b), clamp((int) Math.round(a * 255)));
    }

    private static int clamp(int v) {
        return Math.max(0, Math.min(255, v));
    }

    // Shared brushed-gunmetal panel texture: the player/enemy armor plating and the knife's PBR
    // skin (see GunModels/EnemyModel). Built the same color+height -> normal/ARM way as the
    // rifle/SMG skins (buildSkinMaps); mirrors web/js/textures.js paintMetalColor/paintMetalHeight.
    private static void paintMetalColor(Graphics2D g, int size, Random r) {
        g.setColor(new Color(0xaab0bb));
        g.fillRect(0, 0, size, size);
        for (int i = 0; i < 3000; i++) {
            double a = r.nextDouble() * 0.06;
            g.setColor(r.nextBoolean() ? rgba(0, 0, 0, a) : rgba(255, 255, 255, a));
            g.fillRect((int) (r.nextDouble() * size), (int) (r.nextDouble() * size), 2, 2);
        }
        int tile = size / 4;
        g.setColor(rgba(30, 30, 35, 0.35));
        g.setStroke(new BasicStroke(2));
        for (int x = 0; x <= size; x += tile) g.drawLine(x, 0, x, size);
        for (int y = 0; y <= size; y += tile) g.drawLine(0, y, size, y);
        g.setColor(rgba(230, 230, 235, 0.9));
        for (int x = 0; x <= size; x += tile) {
            for (int y = 0; y <= size; y += tile) {
                g.fill(new Ellipse2D.Double(x + 6 - 2.5, y + 6 - 2.5, 5, 5));
                g.fill(new Ellipse2D.Double(x + tile - 6 - 2.5, y + 6 - 2.5, 5, 5));
            }
        }
    }

    private static void paintMetalHeight(Graphics2D g, int size, Random r) {
        g.setColor(new Color(128, 128, 128));
        g.fillRect(0, 0, size, size);
        for (int i = 0; i < 4000; i++) {
            int v = 128 + (int) Math.round((r.nextDouble() - 0.5) * 10);
            g.setColor(new Color(v, v, v));
            g.fillRect((int) (r.nextDouble() * size), (int) (r.nextDouble() * size), 2, 2);
        }
        int tile = size / 4;
        g.setColor(new Color(90, 90, 90)); // seam groove, recessed
        g.setStroke(new BasicStroke(2));
        for (int x = 0; x <= size; x += tile) g.drawLine(x, 0, x, size);
        for (int y = 0; y <= size; y += tile) g.drawLine(0, y, size, y);
        g.setColor(new Color(190, 190, 190)); // rivet heads, raised
        for (int x = 0; x <= size; x += tile) {
            for (int y = 0; y <= size; y += tile) {
                g.fill(new Ellipse2D.Double(x + 6 - 2.5, y + 6 - 2.5, 5, 5));
                g.fill(new Ellipse2D.Double(x + tile - 6 - 2.5, y + 6 - 2.5, 5, 5));
            }
        }
    }

    // SMG skin, after the concept art (Downloads/SMG.jpg): a charcoal body with angular chamfered panels,
    // a chevron-ended amber band with black ticks, amber rails and caret glyphs, a vent, and scuffs.
    // Mirrors web/js/textures.js paintSmgSkin; keep the two in step. Coordinates are the old 256-space
    // ones x4 (SKIN_SIZE is now 1024); paintSmgHeight below draws the same shapes as height deltas, used
    // to derive the normal/ARM maps (see buildSkinMaps/deriveNormal/deriveArm).
    private static final int[][] SMG_PANELS = {{32, 32, 480, 280, 40}, {544, 40, 448, 256, 48}, {32, 368, 336, 232, 32},
                                                {416, 336, 576, 288, 48}, {32, 656, 416, 320, 56}, {496, 664, 496, 312, 40}};

    private static void paintSmgBase(Graphics2D g, int size) {
        g.setPaint(new GradientPaint(0, 0, new Color(0x3d4149), 0, size, new Color(0x1d1f24)));
        g.fillRect(0, 0, size, size);
    }

    private static void paintSmgSkin(Graphics2D g, int size, Random r) {
        paintSmgBase(g, size);
        for (int i = 0; i < 6000; i++) {
            g.setColor(r.nextBoolean() ? rgba(0, 0, 0, 0.12) : rgba(255, 255, 255, 0.05));
            int s = 4 + r.nextInt(8);
            g.fillRect((int) (r.nextDouble() * size), (int) (r.nextDouble() * size), s, s);
        }
        for (int i = 0; i < 24000; i++) {
            g.setColor(r.nextBoolean() ? rgba(0, 0, 0, 0.06) : rgba(255, 255, 255, 0.03));
            g.fillRect((int) (r.nextDouble() * size), (int) (r.nextDouble() * size), 1, 1);
        }
        for (int[] p : SMG_PANELS) {
            Path2D.Double outer = chamfer(p[0], p[1], p[2], p[3], p[4]);
            g.setColor(new Color(0x2a2d33));
            g.fill(outer);
            g.setStroke(new BasicStroke(6));
            g.setColor(new Color(0x646b76));
            g.draw(outer);
            Path2D.Double inner = chamfer(p[0] + 10, p[1] + 10, p[2] - 20, p[3] - 20, p[4] - 8);
            g.setStroke(new BasicStroke(5));
            g.setColor(rgba(0, 0, 0, 0.5));
            g.draw(inner);
        }
        g.setColor(new Color(0x0c0d0f));
        for (int i = 0; i < 10; i++) g.fillRect(560, 720 + i * 25, 360, 10);
        Path2D.Double band = new Path2D.Double();
        band.moveTo(72, 448);
        band.lineTo(824, 448);
        band.lineTo(912, 488);
        band.lineTo(824, 528);
        band.lineTo(72, 528);
        band.closePath();
        g.setColor(new Color(0xf0a21c));
        g.fill(band);
        g.setColor(new Color(0x1a1b1f));
        for (int x = 136; x < 800; x += 88) g.fillRect(x, 464, 24, 48);
        g.setColor(new Color(0xe6951a));
        g.fillRect(600, 152, 360, 12);
        g.fillRect(72, 800, 336, 12);
        g.setColor(new Color(0xf0a21c));
        g.setStroke(new BasicStroke(10));
        for (int x : new int[]{88, 152, 216, 280}) {
            Path2D.Double caret = new Path2D.Double();
            caret.moveTo(x, 736);
            caret.lineTo(x + 24, 704);
            caret.lineTo(x + 48, 736);
            g.draw(caret);
        }
        g.setStroke(new BasicStroke(3));
        g.setColor(rgba(255, 255, 255, 0.18));
        g.drawLine(640, 280, 840, 256);
        g.drawLine(240, 600, 384, 584);
    }

    private static void paintSmgHeight(Graphics2D g, int size, Random r) {
        g.setColor(new Color(128, 128, 128));
        g.fillRect(0, 0, size, size);
        for (int i = 0; i < 4000; i++) {
            int v = 128 + (int) Math.round((r.nextDouble() - 0.5) * 16);
            g.setColor(new Color(v, v, v));
            g.fillRect((int) (r.nextDouble() * size), (int) (r.nextDouble() * size), 3, 3);
        }
        for (int[] p : SMG_PANELS) {
            Path2D.Double outer = chamfer(p[0], p[1], p[2], p[3], p[4]);
            g.setColor(new Color(150, 150, 150));
            g.fill(outer);
            g.setStroke(new BasicStroke(6));
            g.setColor(new Color(195, 195, 195));
            g.draw(outer);
            Path2D.Double inner = chamfer(p[0] + 10, p[1] + 10, p[2] - 20, p[3] - 20, p[4] - 8);
            g.setStroke(new BasicStroke(5));
            g.setColor(new Color(70, 70, 70));
            g.draw(inner);
        }
        g.setColor(new Color(40, 40, 40));
        for (int i = 0; i < 10; i++) g.fillRect(560, 720 + i * 25, 360, 10);
        Path2D.Double band = new Path2D.Double();
        band.moveTo(72, 448);
        band.lineTo(824, 448);
        band.lineTo(912, 488);
        band.lineTo(824, 528);
        band.lineTo(72, 528);
        band.closePath();
        g.setColor(new Color(170, 170, 170));
        g.fill(band);
        g.setColor(new Color(90, 90, 90));
        for (int x = 136; x < 800; x += 88) g.fillRect(x, 464, 24, 48);
        g.setColor(new Color(165, 165, 165));
        g.fillRect(600, 152, 360, 12);
        g.fillRect(72, 800, 336, 12);
        g.setColor(new Color(175, 175, 175));
        g.setStroke(new BasicStroke(10));
        for (int x : new int[]{88, 152, 216, 280}) {
            Path2D.Double caret = new Path2D.Double();
            caret.moveTo(x, 736);
            caret.lineTo(x + 24, 704);
            caret.lineTo(x + 48, 736);
            g.draw(caret);
        }
        g.setStroke(new BasicStroke(3));
        g.setColor(new Color(160, 160, 160));
        g.drawLine(640, 280, 840, 256);
        g.drawLine(240, 600, 384, 584);
    }

    private static Path2D.Double chamfer(float x, float y, float w, float h, float c) {
        Path2D.Double p = new Path2D.Double();
        p.moveTo(x + c, y);
        p.lineTo(x + w - c, y);
        p.lineTo(x + w, y + c);
        p.lineTo(x + w, y + h - c);
        p.lineTo(x + w - c, y + h);
        p.lineTo(x + c, y + h);
        p.lineTo(x, y + h - c);
        p.lineTo(x, y + c);
        p.closePath();
        return p;
    }

    // AR skin, after the concept art (Downloads/AR.jpg): blue-black armor built from faceted plates with thin
    // dark seams, slanted vent slots, and a few small red accents. Mirrors web/js/textures.js paintArSkin.
    // Coordinates are the old 256-space ones x4; paintArHeight below draws the same shapes as height deltas.
    private static final int[][][] AR_PLATES = {
        {{24, 80}, {480, 32}, {600, 160}, {480, 280}, {40, 312}},
        {{560, 56}, {992, 88}, {984, 312}, {672, 280}, {560, 184}},
        {{24, 384}, {360, 400}, {440, 560}, {280, 704}, {32, 640}},
        {{480, 400}, {984, 368}, {944, 600}, {600, 640}, {472, 520}},
        {{40, 760}, {368, 728}, {496, 856}, {400, 1000}, {56, 984}},
        {{560, 744}, {960, 704}, {992, 960}, {640, 1000}, {520, 880}}
    };

    private static void paintArBase(Graphics2D g, int size) {
        g.setPaint(new GradientPaint(0, 0, new Color(0x5f646e), 0, size, new Color(0x3f434b)));
        g.fillRect(0, 0, size, size);
    }

    private static void paintArSkin(Graphics2D g, int size, Random r) {
        paintArBase(g, size);
        for (int i = 0; i < 4800; i++) {
            g.setColor(r.nextBoolean() ? rgba(0, 0, 0, 0.14) : rgba(255, 255, 255, 0.04));
            int s = 4 + r.nextInt(8);
            g.fillRect((int) (r.nextDouble() * size), (int) (r.nextDouble() * size), s, s);
        }
        for (int i = 0; i < 20000; i++) {
            g.setColor(r.nextBoolean() ? rgba(0, 0, 0, 0.07) : rgba(255, 255, 255, 0.025));
            g.fillRect((int) (r.nextDouble() * size), (int) (r.nextDouble() * size), 1, 1);
        }
        for (int[][] plate : AR_PLATES) {
            Path2D.Double shape = polygon(plate);
            g.setColor(new Color(0x4f545d));
            g.fill(shape);
            g.setStroke(new BasicStroke(9));
            g.setColor(new Color(0x1c1e22));
            g.draw(shape);
            g.setStroke(new BasicStroke(6));
            g.setColor(new Color(0x7d848f));
            g.drawLine(plate[0][0], plate[0][1], plate[1][0], plate[1][1]);
        }
        g.setColor(new Color(0x0b0c0e));
        for (int i = 0; i < 8; i++) {
            int x = 680 + i * 48;
            Path2D.Double slot = new Path2D.Double();
            slot.moveTo(x, 416);
            slot.lineTo(x + 32, 416);
            slot.lineTo(x - 8, 464);
            slot.lineTo(x - 40, 464);
            slot.closePath();
            g.fill(slot);
        }
        g.setColor(new Color(0xb3262e));
        g.fillRect(56, 824, 160, 16);
        g.fillRect(600, 520, 104, 12);
        g.fillRect(824, 928, 72, 12);
        g.setStroke(new BasicStroke(3));
        g.setColor(rgba(255, 255, 255, 0.12));
        g.drawLine(160, 160, 384, 136);
        g.drawLine(720, 880, 904, 856);
    }

    private static void paintArHeight(Graphics2D g, int size, Random r) {
        g.setColor(new Color(128, 128, 128));
        g.fillRect(0, 0, size, size);
        for (int i = 0; i < 4000; i++) {
            int v = 128 + (int) Math.round((r.nextDouble() - 0.5) * 16);
            g.setColor(new Color(v, v, v));
            g.fillRect((int) (r.nextDouble() * size), (int) (r.nextDouble() * size), 3, 3);
        }
        for (int[][] plate : AR_PLATES) {
            Path2D.Double shape = polygon(plate);
            g.setColor(new Color(150, 150, 150));
            g.fill(shape);
            g.setStroke(new BasicStroke(9));
            g.setColor(new Color(70, 70, 70));
            g.draw(shape);
            g.setStroke(new BasicStroke(6));
            g.setColor(new Color(195, 195, 195));
            g.drawLine(plate[0][0], plate[0][1], plate[1][0], plate[1][1]);
        }
        g.setColor(new Color(40, 40, 40));
        for (int i = 0; i < 8; i++) {
            int x = 680 + i * 48;
            Path2D.Double slot = new Path2D.Double();
            slot.moveTo(x, 416);
            slot.lineTo(x + 32, 416);
            slot.lineTo(x - 8, 464);
            slot.lineTo(x - 40, 464);
            slot.closePath();
            g.fill(slot);
        }
        g.setColor(new Color(155, 155, 155));
        g.fillRect(56, 824, 160, 16);
        g.fillRect(600, 520, 104, 12);
        g.fillRect(824, 928, 72, 12);
        g.setStroke(new BasicStroke(3));
        g.setColor(new Color(170, 170, 170));
        g.drawLine(160, 160, 384, 136);
        g.drawLine(720, 880, 904, 856);
    }

    private static Path2D.Double polygon(int[][] pts) {
        Path2D.Double p = new Path2D.Double();
        p.moveTo(pts[0][0], pts[0][1]);
        for (int i = 1; i < pts.length; i++) p.lineTo(pts[i][0], pts[i][1]);
        p.closePath();
        return p;
    }

    private static void paintHazard(Graphics2D g, int size, Random r) {
        g.setColor(new Color(0xc81e1e));
        g.fillRect(0, 0, size, size);
        AffineTransform saved = g.getTransform();
        g.translate(size / 2.0, size / 2.0);
        g.rotate(Math.PI / 4);
        g.translate(-size, -size);
        g.setColor(new Color(0x1a1a1a));
        double stripe = size / 5.0;
        for (double x = 0; x < size * 3; x += stripe * 2) g.fillRect((int) x, 0, (int) stripe, size * 2);
        g.setTransform(saved);
    }

    public void cleanup() {
        metal.cleanup();
        metalNormal.cleanup();
        metalArm.cleanup();
        hazard.cleanup();
        smgSkin.cleanup();
        smgSkinNormal.cleanup();
        smgSkinArm.cleanup();
        arSkin.cleanup();
        arSkinNormal.cleanup();
        arSkinArm.cleanup();
        white.cleanup();
        flatNormal.cleanup();
        for (Surface s : new Surface[]{grass, concrete, brushed, plaster, rock, bark, leaf}) {
            s.color.cleanup();
            s.normal.cleanup();
            s.arm.cleanup();
            s.opacity.cleanup();
        }
    }
}

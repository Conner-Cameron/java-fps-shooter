#version 330 core
in vec2 vPos;
out vec4 FragColor;

uniform vec3 topColor;
uniform vec3 bottomColor;

// A cheap, standard filmic fit (Narkowicz): rolls off bright highlights instead of clipping them to
// flat white, matching the web client's THREE.ACESFilmicToneMapping for the same look on both clients.
vec3 acesFilm(vec3 x) {
    const float a = 2.51, b = 0.03, c = 2.43, d = 0.59, e = 0.14;
    return clamp((x * (a * x + b)) / (x * (c * x + d) + e), 0.0, 1.0);
}

void main() {
    float t = clamp(vPos.y * 0.5 + 0.5, 0.0, 1.0);
    FragColor = vec4(acesFilm(mix(bottomColor, topColor, t)), 1.0);
}

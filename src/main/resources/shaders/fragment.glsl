#version 330 core
in vec3 vWorldPos;
in vec3 vNormal;
in vec2 vUV;
out vec4 FragColor;

uniform sampler2D tex;
uniform vec3 color;
uniform float alpha;
uniform vec3 emissive;
uniform vec3 viewPos;
uniform vec3 lightDir;
uniform vec3 lightColor;
uniform vec3 ambientColor;
uniform vec3 fogColor;
uniform float fogNear;
uniform float fogFar;

// A cheap, standard filmic fit (Narkowicz): rolls off bright highlights instead of clipping them to
// flat white, matching the web client's THREE.ACESFilmicToneMapping for the same look on both clients.
vec3 acesFilm(vec3 x) {
    const float a = 2.51, b = 0.03, c = 2.43, d = 0.59, e = 0.14;
    return clamp((x * (a * x + b)) / (x * (c * x + d) + e), 0.0, 1.0);
}

void main() {
    vec3 baseColor = texture(tex, vUV).rgb * color;

    vec3 N = normalize(vNormal);
    vec3 L = normalize(-lightDir);
    float diff = max(dot(N, L), 0.0);

    vec3 V = normalize(viewPos - vWorldPos);
    vec3 H = normalize(L + V);
    float spec = pow(max(dot(N, H), 0.0), 32.0) * 0.15;

    vec3 lit = baseColor * (ambientColor + lightColor * diff) + lightColor * spec + emissive;

    float dist = length(viewPos - vWorldPos);
    float fogFactor = clamp((fogFar - dist) / (fogFar - fogNear), 0.0, 1.0);
    vec3 finalColor = mix(fogColor, lit, fogFactor);
    finalColor = acesFilm(finalColor);

    FragColor = vec4(finalColor, alpha);
}

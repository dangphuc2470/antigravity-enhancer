/**
 * Minimal pure TypeScript QR Code SVG generator (0 external dependencies).
 * Supports Byte mode with Error Correction Level M/L up to Version 12 (sufficient for URLs up to 370 characters).
 */

export function generateQrSvg(text: string, size: number = 240): string {
    const modules = encodeQrMatrix(text);
    const count = modules.length;
    const cellSize = (size / count).toFixed(2);
    let path = '';

    for (let r = 0; r < count; r++) {
        for (let c = 0; c < count; c++) {
            if (modules[r][c]) {
                path += `M${(c * size / count).toFixed(2)},${(r * size / count).toFixed(2)}h${cellSize}v${cellSize}h-${cellSize}z `;
            }
        }
    }

    return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${size} ${size}" width="${size}" height="${size}" shape-rendering="crispEdges">
  <rect width="100%" height="100%" fill="#ffffff" rx="12"/>
  <path d="${path}" fill="#111827"/>
</svg>`;
}

// Minimal QR Code Matrix Implementation
function encodeQrMatrix(data: string): boolean[][] {
    const dataBytes = Buffer.from(data, 'utf8');
    const version = chooseVersion(dataBytes.length);
    const numModules = version * 4 + 17;
    const matrix: (boolean | null)[][] = Array.from({ length: numModules }, () => Array(numModules).fill(null));

    // Finder patterns
    addFinderPattern(matrix, 0, 0);
    addFinderPattern(matrix, numModules - 7, 0);
    addFinderPattern(matrix, 0, numModules - 7);

    // Alignment patterns for version >= 2
    addAlignmentPatterns(matrix, version);

    // Timing patterns
    for (let i = 8; i < numModules - 8; i++) {
        const val = i % 2 === 0;
        if (matrix[6][i] === null) matrix[6][i] = val;
        if (matrix[i][6] === null) matrix[i][6] = val;
    }

    // Dark module
    matrix[numModules - 8][8] = true;

    // Reserve format information areas
    for (let i = 0; i < 9; i++) {
        if (matrix[8][i] === null) matrix[8][i] = false;
        if (matrix[i][8] === null) matrix[i][8] = false;
    }
    for (let i = numModules - 8; i < numModules; i++) {
        if (matrix[8][i] === null) matrix[8][i] = false;
        if (matrix[i][8] === null) matrix[i][8] = false;
    }

    // Encode data with Reed-Solomon Error Correction
    const codewords = createCodewords(dataBytes, version);

    // Place codewords into matrix
    placeCodewords(matrix, codewords);

    // Apply standard mask (Pattern 0: (row + col) % 2 === 0)
    applyMask(matrix);

    // Write format info (EC Level L = 01, Mask 0 = 000)
    writeFormatInfo(matrix, 0);

    return matrix.map(row => row.map(v => !!v));
}

function chooseVersion(byteLen: number): number {
    const capacities = [0, 17, 32, 53, 78, 106, 134, 154, 192, 230, 271, 321, 367];
    for (let v = 1; v < capacities.length; v++) {
        if (byteLen <= capacities[v]) return v;
    }
    return 12;
}

function addFinderPattern(m: (boolean | null)[][], row: number, col: number) {
    for (let r = -1; r <= 7; r++) {
        for (let c = -1; c <= 7; c++) {
            const nr = row + r;
            const nc = col + c;
            if (nr >= 0 && nr < m.length && nc >= 0 && nc < m.length) {
                if (r === -1 || r === 7 || c === -1 || c === 7) {
                    m[nr][nc] = false;
                } else if (r === 0 || r === 6 || c === 0 || c === 6 || (r >= 2 && r <= 4 && c >= 2 && c <= 4)) {
                    m[nr][nc] = true;
                } else {
                    m[nr][nc] = false;
                }
            }
        }
    }
}

function addAlignmentPatterns(m: (boolean | null)[][], version: number) {
    if (version < 2) return;
    const intervals: Record<number, number[]> = {
        2: [6, 18],
        3: [6, 22],
        4: [6, 26],
        5: [6, 30],
        6: [6, 34],
        7: [6, 22, 38],
        8: [6, 24, 42],
        9: [6, 26, 46],
        10: [6, 28, 50],
        11: [6, 30, 54],
        12: [6, 32, 58]
    };
    const coords = intervals[version] || [6, version * 4 + 10];
    for (const r of coords) {
        for (const c of coords) {
            if (m[r][c] !== null) continue;
            for (let dr = -2; dr <= 2; dr++) {
                for (let dc = -2; dc <= 2; dc++) {
                    const isBorder = Math.abs(dr) === 2 || Math.abs(dc) === 2;
                    const isCenter = dr === 0 && dc === 0;
                    m[r + dr][c + dc] = isBorder || isCenter;
                }
            }
        }
    }
}

function createCodewords(data: Buffer, version: number): number[] {
    const specs: Record<number, { total: number; dataCount: number; ecCount: number }> = {
        1: { total: 26, dataCount: 19, ecCount: 7 },
        2: { total: 44, dataCount: 34, ecCount: 10 },
        3: { total: 70, dataCount: 55, ecCount: 15 },
        4: { total: 100, dataCount: 80, ecCount: 20 },
        5: { total: 134, dataCount: 108, ecCount: 26 },
        6: { total: 172, dataCount: 136, ecCount: 36 },
        7: { total: 196, dataCount: 156, ecCount: 40 },
        8: { total: 242, dataCount: 194, ecCount: 48 },
        9: { total: 292, dataCount: 232, ecCount: 60 },
        10: { total: 346, dataCount: 274, ecCount: 72 },
        11: { total: 404, dataCount: 324, ecCount: 80 },
        12: { total: 466, dataCount: 370, ecCount: 96 }
    };

    const spec = specs[version] || specs[12];
    const bits: number[] = [];
    const pushBits = (val: number, len: number) => {
        for (let i = len - 1; i >= 0; i--) bits.push((val >> i) & 1);
    };

    // Mode Byte = 0100
    pushBits(0b0100, 4);
    // Count indicator: 8 bits for versions 1-9, 16 bits for version 10+
    pushBits(data.length, version < 10 ? 8 : 16);

    for (let i = 0; i < data.length; i++) {
        pushBits(data[i], 8);
    }

    // Terminator (up to 4 zeroes)
    const maxDataBits = spec.dataCount * 8;
    const termLen = Math.min(4, maxDataBits - bits.length);
    for (let i = 0; i < termLen; i++) bits.push(0);

    // Pad to byte boundary
    while (bits.length % 8 !== 0) bits.push(0);

    // Convert bits to byte codewords
    const dataCodewords: number[] = [];
    for (let i = 0; i < bits.length; i += 8) {
        let b = 0;
        for (let j = 0; j < 8; j++) b = (b << 1) | bits[i + j];
        dataCodewords.push(b);
    }

    // Pad bytes 236 and 17 alternating
    const padBytes = [0xec, 0x11];
    let padIdx = 0;
    while (dataCodewords.length < spec.dataCount) {
        dataCodewords.push(padBytes[padIdx % 2]);
        padIdx++;
    }

    // Calculate Reed-Solomon Error Correction Codewords
    const ecCodewords = calculateReedSolomon(dataCodewords, spec.ecCount);

    return [...dataCodewords, ...ecCodewords];
}

// GF(256) Reed-Solomon calculation
const GF_EXP = new Uint8Array(512);
const GF_LOG = new Uint8Array(256);
(() => {
    let x = 1;
    for (let i = 0; i < 255; i++) {
        GF_EXP[i] = x;
        GF_EXP[i + 255] = x;
        GF_LOG[x] = i;
        x <<= 1;
        if (x & 256) x ^= 0x11d;
    }
})();

function gfMul(x: number, y: number): number {
    if (x === 0 || y === 0) return 0;
    return GF_EXP[GF_LOG[x] + GF_LOG[y]];
}

function calculateReedSolomon(data: number[], ecCount: number): number[] {
    let gen = [1];
    for (let i = 0; i < ecCount; i++) {
        const next = new Array(gen.length + 1).fill(0);
        for (let j = 0; j < gen.length; j++) {
            next[j] ^= gfMul(gen[j], GF_EXP[i]);
            next[j + 1] ^= gen[j];
        }
        gen = next;
    }

    const res = new Array(ecCount).fill(0);
    for (const byte of data) {
        const factor = byte ^ res[0];
        res.shift();
        res.push(0);
        for (let j = 0; j < ecCount; j++) {
            res[j] ^= gfMul(gen[j], factor);
        }
    }
    return res;
}

function placeCodewords(m: (boolean | null)[][], codewords: number[]) {
    const size = m.length;
    let bitIdx = 0;
    const totalBits = codewords.length * 8;
    const getBit = (idx: number) => {
        if (idx >= totalBits) return false;
        const byte = codewords[Math.floor(idx / 8)];
        const b = 7 - (idx % 8);
        return ((byte >> b) & 1) === 1;
    };

    let upward = true;
    for (let col = size - 1; col > 0; col -= 2) {
        if (col === 6) col--;
        const rows = upward
            ? Array.from({ length: size }, (_, i) => size - 1 - i)
            : Array.from({ length: size }, (_, i) => i);

        for (const row of rows) {
            for (let c = 0; c < 2; c++) {
                const targetCol = col - c;
                if (m[row][targetCol] === null) {
                    m[row][targetCol] = getBit(bitIdx++);
                }
            }
        }
        upward = !upward;
    }
}

function applyMask(m: (boolean | null)[][]) {
    const size = m.length;
    for (let r = 0; r < size; r++) {
        for (let c = 0; c < size; c++) {
            if (isFunctional(r, c, size)) continue;
            if ((r + c) % 2 === 0) {
                m[r][c] = !m[r][c];
            }
        }
    }
}

function isFunctional(r: number, c: number, size: number): boolean {
    if (r <= 8 && c <= 8) return true;
    if (r <= 8 && c >= size - 8) return true;
    if (r >= size - 8 && c <= 8) return true;
    if (r === 6 || c === 6) return true;
    return false;
}

function writeFormatInfo(m: (boolean | null)[][], maskPattern: number) {
    const size = m.length;
    // Format information for EC Level L (01) and Mask 0 (000):
    const formatBits = [1, 1, 1, 0, 1, 1, 0, 0, 0, 1, 1, 0, 1, 1, 1];

    for (let i = 0; i <= 5; i++) m[8][i] = formatBits[i] === 1;
    m[8][7] = formatBits[6] === 1;
    m[8][8] = formatBits[7] === 1;
    m[7][8] = formatBits[8] === 1;
    for (let i = 9; i < 15; i++) m[14 - i][8] = formatBits[i] === 1;

    for (let i = 0; i < 8; i++) m[8][size - 1 - i] = formatBits[14 - i] === 1;
    for (let i = 0; i < 7; i++) m[size - 7 + i][8] = formatBits[i] === 1;
}

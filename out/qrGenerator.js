"use strict";
/**
 * Pure TypeScript QR Code SVG generator (0 external dependencies).
 * ISO/IEC 18004 compliant Byte mode, EC Level L, Versions 1-12 (up to 367 bytes).
 */
Object.defineProperty(exports, "__esModule", { value: true });
exports.generateQrSvg = generateQrSvg;
function generateQrSvg(text, size = 240) {
    const modules = encodeQrMatrix(text);
    const count = modules.length;
    const quiet = 4;
    const total = count + quiet * 2;
    const cell = size / total;
    let path = '';
    for (let r = 0; r < count; r++) {
        for (let c = 0; c < count; c++) {
            if (modules[r][c]) {
                const x = ((c + quiet) * cell).toFixed(2);
                const y = ((r + quiet) * cell).toFixed(2);
                const w = cell.toFixed(2);
                path += `M${x},${y}h${w}v${w}h-${w}z`;
            }
        }
    }
    return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${size} ${size}" width="${size}" height="${size}" shape-rendering="crispEdges">
  <rect width="100%" height="100%" fill="#ffffff" rx="12"/>
  <path d="${path}" fill="#111827"/>
</svg>`;
}
const VERSION_SPECS = {
    1: { dataBytes: 17, ecPerBlock: 7, g1Blocks: 1, g1Data: 19, g2Blocks: 0, g2Data: 0 },
    2: { dataBytes: 32, ecPerBlock: 10, g1Blocks: 1, g1Data: 34, g2Blocks: 0, g2Data: 0 },
    3: { dataBytes: 53, ecPerBlock: 15, g1Blocks: 1, g1Data: 55, g2Blocks: 0, g2Data: 0 },
    4: { dataBytes: 78, ecPerBlock: 20, g1Blocks: 1, g1Data: 80, g2Blocks: 0, g2Data: 0 },
    5: { dataBytes: 106, ecPerBlock: 26, g1Blocks: 1, g1Data: 108, g2Blocks: 0, g2Data: 0 },
    6: { dataBytes: 134, ecPerBlock: 18, g1Blocks: 2, g1Data: 68, g2Blocks: 0, g2Data: 0 },
    7: { dataBytes: 154, ecPerBlock: 20, g1Blocks: 2, g1Data: 78, g2Blocks: 0, g2Data: 0 },
    8: { dataBytes: 192, ecPerBlock: 24, g1Blocks: 2, g1Data: 97, g2Blocks: 0, g2Data: 0 },
    9: { dataBytes: 230, ecPerBlock: 30, g1Blocks: 2, g1Data: 116, g2Blocks: 0, g2Data: 0 },
    10: { dataBytes: 271, ecPerBlock: 18, g1Blocks: 2, g1Data: 68, g2Blocks: 2, g2Data: 69 },
    11: { dataBytes: 321, ecPerBlock: 20, g1Blocks: 4, g1Data: 81, g2Blocks: 0, g2Data: 0 },
    12: { dataBytes: 367, ecPerBlock: 24, g1Blocks: 2, g1Data: 92, g2Blocks: 2, g2Data: 93 }
};
const ALIGNMENT_COORDS = {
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
function chooseVersion(byteLen) {
    for (let v = 1; v <= 12; v++) {
        if (byteLen <= VERSION_SPECS[v].dataBytes)
            return v;
    }
    return 12;
}
function encodeQrMatrix(data) {
    const raw = Buffer.from(data, 'utf8');
    const version = chooseVersion(raw.length);
    const maxLen = VERSION_SPECS[version].dataBytes;
    const dataBytes = raw.length > maxLen ? raw.subarray(0, maxLen) : raw;
    const size = version * 4 + 17;
    const modules = Array.from({ length: size }, () => Array(size).fill(false));
    const isFunc = Array.from({ length: size }, () => Array(size).fill(false));
    const setFunc = (r, c, val) => {
        if (r >= 0 && r < size && c >= 0 && c < size) {
            modules[r][c] = val;
            isFunc[r][c] = true;
        }
    };
    // Finder patterns + separators
    const addFinder = (row, col) => {
        for (let dr = -1; dr <= 7; dr++) {
            for (let dc = -1; dc <= 7; dc++) {
                const nr = row + dr;
                const nc = col + dc;
                if (nr < 0 || nr >= size || nc < 0 || nc >= size)
                    continue;
                const isDark = dr >= 0 && dr <= 6 && dc >= 0 && dc <= 6 &&
                    (dr === 0 || dr === 6 || dc === 0 || dc === 6 || (dr >= 2 && dr <= 4 && dc >= 2 && dc <= 4));
                setFunc(nr, nc, isDark);
            }
        }
    };
    addFinder(0, 0);
    addFinder(size - 7, 0);
    addFinder(0, size - 7);
    // Alignment patterns (Version >= 2)
    if (version >= 2) {
        const coords = ALIGNMENT_COORDS[version];
        for (const r of coords) {
            for (const c of coords) {
                if (isFunc[r][c])
                    continue;
                for (let dr = -2; dr <= 2; dr++) {
                    for (let dc = -2; dc <= 2; dc++) {
                        const isDark = Math.abs(dr) === 2 || Math.abs(dc) === 2 || (dr === 0 && dc === 0);
                        setFunc(r + dr, c + dc, isDark);
                    }
                }
            }
        }
    }
    // Timing patterns
    for (let i = 8; i < size - 8; i++) {
        const val = i % 2 === 0;
        if (!isFunc[6][i])
            setFunc(6, i, val);
        if (!isFunc[i][6])
            setFunc(i, 6, val);
    }
    // Dark module
    setFunc(size - 8, 8, true);
    // Reserve format info areas
    for (let i = 0; i < 9; i++) {
        if (!isFunc[8][i])
            setFunc(8, i, false);
        if (!isFunc[i][8])
            setFunc(i, 8, false);
    }
    for (let i = size - 8; i < size; i++) {
        if (!isFunc[8][i])
            setFunc(8, i, false);
        if (!isFunc[i][8])
            setFunc(i, 8, false);
    }
    // Version info areas (Version >= 7)
    if (version >= 7) {
        const verBits = getVersionInfoBits(version);
        for (let i = 0; i < 18; i++) {
            const bit = ((verBits >> i) & 1) === 1;
            const a = Math.floor(i / 3);
            const b = size - 11 + (i % 3);
            setFunc(a, b, bit);
            setFunc(b, a, bit);
        }
    }
    // Build interleaved codewords
    const codewords = createCodewords(dataBytes, version);
    // Place codewords in zigzag pattern
    let bitIdx = 0;
    const totalBits = codewords.length * 8;
    let upward = true;
    for (let col = size - 1; col > 0; col -= 2) {
        if (col === 6)
            col--;
        for (let step = 0; step < size; step++) {
            const row = upward ? size - 1 - step : step;
            for (let dc = 0; dc < 2; dc++) {
                const c = col - dc;
                if (!isFunc[row][c]) {
                    let bit = false;
                    if (bitIdx < totalBits) {
                        const byte = codewords[bitIdx >> 3];
                        bit = ((byte >> (7 - (bitIdx & 7))) & 1) === 1;
                        bitIdx++;
                    }
                    modules[row][c] = bit;
                }
            }
        }
        upward = !upward;
    }
    // Evaluate all 8 masks and pick the lowest penalty
    let bestMask = 0;
    let bestPenalty = Infinity;
    for (let m = 0; m < 8; m++) {
        const test = modules.map(row => row.slice());
        applyMask(test, isFunc, m);
        writeFormatInfo(test, m);
        const pen = calcPenalty(test);
        if (pen < bestPenalty) {
            bestPenalty = pen;
            bestMask = m;
        }
    }
    applyMask(modules, isFunc, bestMask);
    writeFormatInfo(modules, bestMask);
    return modules;
}
function createCodewords(data, version) {
    const spec = VERSION_SPECS[version];
    const totalDataCodewords = spec.g1Blocks * spec.g1Data + spec.g2Blocks * spec.g2Data;
    const bits = [];
    const pushBits = (val, len) => {
        for (let i = len - 1; i >= 0; i--)
            bits.push((val >> i) & 1);
    };
    // Byte mode (0100) + character count
    pushBits(0b0100, 4);
    pushBits(data.length, version < 10 ? 8 : 16);
    for (let i = 0; i < data.length; i++)
        pushBits(data[i], 8);
    // Terminator
    const maxDataBits = totalDataCodewords * 8;
    const termLen = Math.min(4, maxDataBits - bits.length);
    for (let i = 0; i < termLen; i++)
        bits.push(0);
    while (bits.length % 8 !== 0)
        bits.push(0);
    const dataCodewords = [];
    for (let i = 0; i < bits.length; i += 8) {
        let b = 0;
        for (let j = 0; j < 8; j++)
            b = (b << 1) | bits[i + j];
        dataCodewords.push(b);
    }
    const padBytes = [0xec, 0x11];
    let padIdx = 0;
    while (dataCodewords.length < totalDataCodewords) {
        dataCodewords.push(padBytes[padIdx % 2]);
        padIdx++;
    }
    // Split into blocks & compute RS EC codewords per block
    const dataBlocks = [];
    const ecBlocks = [];
    let offset = 0;
    for (let i = 0; i < spec.g1Blocks; i++) {
        const block = dataCodewords.slice(offset, offset + spec.g1Data);
        offset += spec.g1Data;
        dataBlocks.push(block);
        ecBlocks.push(calculateReedSolomon(block, spec.ecPerBlock));
    }
    for (let i = 0; i < spec.g2Blocks; i++) {
        const block = dataCodewords.slice(offset, offset + spec.g2Data);
        offset += spec.g2Data;
        dataBlocks.push(block);
        ecBlocks.push(calculateReedSolomon(block, spec.ecPerBlock));
    }
    // Interleave data codewords
    const result = [];
    const maxDataLen = Math.max(spec.g1Data, spec.g2Data);
    for (let i = 0; i < maxDataLen; i++) {
        for (const block of dataBlocks) {
            if (i < block.length)
                result.push(block[i]);
        }
    }
    // Interleave EC codewords
    for (let i = 0; i < spec.ecPerBlock; i++) {
        for (const ec of ecBlocks) {
            result.push(ec[i]);
        }
    }
    return result;
}
// GF(256) with primitive polynomial 0x11d
const GF_EXP = new Uint8Array(512);
const GF_LOG = new Uint8Array(256);
(() => {
    let x = 1;
    for (let i = 0; i < 255; i++) {
        GF_EXP[i] = x;
        GF_EXP[i + 255] = x;
        GF_LOG[x] = i;
        x <<= 1;
        if (x & 256)
            x ^= 0x11d;
    }
})();
function gfMul(x, y) {
    if (x === 0 || y === 0)
        return 0;
    return GF_EXP[GF_LOG[x] + GF_LOG[y]];
}
function calculateReedSolomon(data, ecCount) {
    // Generator polynomial: prod_{i=0}^{ecCount-1} (x - alpha^i), stored highest-degree first
    let gen = [1];
    for (let i = 0; i < ecCount; i++) {
        const next = new Array(gen.length + 1).fill(0);
        for (let j = 0; j < gen.length; j++) {
            next[j] ^= gen[j];
            next[j + 1] ^= gfMul(gen[j], GF_EXP[i]);
        }
        gen = next;
    }
    const res = new Array(ecCount).fill(0);
    for (const byte of data) {
        const factor = byte ^ res[0];
        res.shift();
        res.push(0);
        for (let j = 0; j < ecCount; j++) {
            res[j] ^= gfMul(gen[j + 1], factor);
        }
    }
    return res;
}
function applyMask(m, isFunc, pattern) {
    const size = m.length;
    for (let r = 0; r < size; r++) {
        for (let c = 0; c < size; c++) {
            if (isFunc[r][c])
                continue;
            let invert = false;
            switch (pattern) {
                case 0:
                    invert = (r + c) % 2 === 0;
                    break;
                case 1:
                    invert = r % 2 === 0;
                    break;
                case 2:
                    invert = c % 3 === 0;
                    break;
                case 3:
                    invert = (r + c) % 3 === 0;
                    break;
                case 4:
                    invert = (Math.floor(r / 2) + Math.floor(c / 3)) % 2 === 0;
                    break;
                case 5:
                    invert = ((r * c) % 2) + ((r * c) % 3) === 0;
                    break;
                case 6:
                    invert = (((r * c) % 2) + ((r * c) % 3)) % 2 === 0;
                    break;
                case 7:
                    invert = (((r + c) % 2) + ((r * c) % 3)) % 2 === 0;
                    break;
            }
            if (invert)
                m[r][c] = !m[r][c];
        }
    }
}
function writeFormatInfo(m, maskPattern) {
    const size = m.length;
    // EC Level L = 01, format data = (01 << 3) | maskPattern
    const data = (0b01 << 3) | (maskPattern & 0b111);
    let rem = data << 10;
    const poly = 0b10100110111;
    for (let i = 14; i >= 10; i--) {
        if ((rem >> i) & 1)
            rem ^= poly << (i - 10);
    }
    const format = ((data << 10) | rem) ^ 0b101010000010010;
    // Bit 14 is MSB, Bit 0 is LSB
    const bit = (idx) => ((format >> idx) & 1) === 1;
    // Top-left around finder (bits 14 down to 0)
    for (let i = 0; i <= 5; i++)
        m[8][i] = bit(14 - i);
    m[8][7] = bit(8);
    m[8][8] = bit(7);
    m[7][8] = bit(6);
    for (let i = 0; i <= 5; i++)
        m[i][8] = bit(i);
    // Bottom-left (bits 14 down to 8) & Top-right (bits 7 down to 0)
    for (let i = 0; i < 7; i++)
        m[size - 1 - i][8] = bit(14 - i);
    for (let i = 0; i < 8; i++)
        m[8][size - 8 + i] = bit(7 - i);
}
function getVersionInfoBits(version) {
    let rem = version << 12;
    const poly = 0b1111100100101;
    for (let i = 17; i >= 12; i--) {
        if ((rem >> i) & 1)
            rem ^= poly << (i - 12);
    }
    return (version << 12) | rem;
}
function calcPenalty(m) {
    const size = m.length;
    let penalty = 0;
    // Rule 1: consecutive runs >= 5
    for (let r = 0; r < size; r++) {
        let run = 1;
        for (let c = 1; c < size; c++) {
            if (m[r][c] === m[r][c - 1]) {
                run++;
            }
            else {
                if (run >= 5)
                    penalty += 3 + (run - 5);
                run = 1;
            }
        }
        if (run >= 5)
            penalty += 3 + (run - 5);
    }
    for (let c = 0; c < size; c++) {
        let run = 1;
        for (let r = 1; r < size; r++) {
            if (m[r][c] === m[r - 1][c]) {
                run++;
            }
            else {
                if (run >= 5)
                    penalty += 3 + (run - 5);
                run = 1;
            }
        }
        if (run >= 5)
            penalty += 3 + (run - 5);
    }
    // Rule 2: 2x2 blocks
    for (let r = 0; r < size - 1; r++) {
        for (let c = 0; c < size - 1; c++) {
            const v = m[r][c];
            if (v === m[r][c + 1] && v === m[r + 1][c] && v === m[r + 1][c + 1]) {
                penalty += 3;
            }
        }
    }
    return penalty;
}

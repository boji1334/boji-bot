// Small full-body animal silhouettes. No accessories, gradients or sprite downloads.
// Shared by live portraits, the favicon and the exported preview.
export const ANIMAL_ART=Object.freeze({
  cat:Object.freeze({
    tail:'M66 81C82 88 88 79 84 68',
    body:'M36 55C30 64 27 77 30 86C33 92 44 90 50 90C58 91 69 92 71 86C74 76 70 63 64 55Z',
    head:'M27 41L25 20Q24 16 29 18L40 27Q50 24 60 27L71 18Q76 16 75 21L73 41C76 55 65 62 50 62C35 62 24 56 27 41Z',
    eyes:Object.freeze([[40,43],[60,43]]),paw:'M48 77V89',
  }),
  rabbit:Object.freeze({
    tail:'M68 76A7 7 0 1 1 68 89',
    ears:'M35 34C28 17 31 6 36 7C43 8 45 24 44 33ZM55 33C55 15 58 6 64 7C70 9 67 24 64 36Z',
    body:'M37 56C29 64 27 79 29 86C31 91 44 90 50 89C58 91 71 92 73 86C75 77 70 63 63 56Z',
    head:'M28 45C28 31 38 27 50 28C64 27 73 33 73 46C74 58 64 64 50 64C36 64 26 58 28 45Z',
    eyes:Object.freeze([[40,45],[60,45]]),paw:'M48 78V89',
  }),
  bird:Object.freeze({
    tail:'M68 73L82 78L68 83Z',
    body:'M27 52C23 36 33 24 49 24C65 24 73 36 72 51C80 62 79 76 69 84C58 93 37 92 28 82C21 74 21 61 27 52Z',
    eyes:Object.freeze([[40,42],[59,42]]),beak:'M47 51L53 51L50 56Z',
    wing:'M32 60C30 69 36 76 44 76',feet:'M40 89V93M59 89V93',
  }),
});

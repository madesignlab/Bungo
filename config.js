// config.js
// The only file you need to edit.

// 1) Paste your Firebase config here (README, Part 1, step 5).
//    It is fine for this to be public. It identifies your project;
//    it is not a password. Your database rules are what protect the data.
export const firebaseConfig = {
  apiKey: "AIzaSyDoY7anfX9nAKcavFjjl0yn5HmQaWiLq-A",
  authDomain: "bungo-5d18d.firebaseapp.com",
  databaseURL: "https://bungo-5d18d-default-rtdb.firebaseio.com",
  projectId: "bungo-5d18d",
  appId: "1:975576372141:web:0d46fad8558f9b07fd4724",
};

// 2) The dictionary. By default the game loads a public list of common
//    English words (the SCOWL word list, sizes 10 to 50, published on npm as
//    "wordlist-english"). Each file has a backup address in case the first
//    one is down.
//
//    To use your own list instead, add a text file to this repo (lowercase,
//    one word per line) and replace everything below with:
//        export const wordLists = ['words.txt'];
const BASES = [
  'https://cdn.jsdelivr.net/npm/wordlist-english@1.2.1/',
  'https://unpkg.com/wordlist-english@1.2.1/',
];
const SIZES = [10, 20, 35, 40, 50];   // add 55 and 60 for a bigger, more obscure dictionary
const FILES = SIZES.flatMap((n) => [`english-words-${n}.json`, `american-words-${n}.json`]);

export const wordLists = FILES.map((file) => BASES.map((base) => base + file));

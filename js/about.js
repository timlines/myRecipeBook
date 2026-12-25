// About This Cookbook (#/about): where the cookbook came from, Kaylee's notebook, and Tim's dedication.
import { element } from './dom.js';

const DEDICATION = [
    'To Kaylee,',
    'When I opened your old recipe book, I discovered that Grandma and Grandpa Ostler had given it to you for Christmas in 2008, before we had even met. Even before our story began, you were preparing to become a mother.',
    'I could see the special connection you shared with your grandparents and how the recipes and traditions they passed down to you have helped shape the wonderful woman and mother you are today.',
    'Over the years, you’ve collected and perfected these recipes and many more. As we’ve raised six wonderful children together, you’ve transformed our home into a beautiful place for our family.',
    'You’ve created a home where sourdough is a prized commodity that never lasts the week, where freshly made rolls are enjoyed while they’re still warm, and where even your dairy-free cake was impossibly better than any dairy cake I’ve ever tasted. You’ve made it a home where, if anyone ever leaves hungry, it’s by their own choice.',
    'One of the things I admire most about you is your ability to create a home amidst the chaos of life. There are always ten gazillion things going on, and yet you are a constant breath of fresh air, keeping mouths fed, dinner made, our bellies full, and our hearts warm.',
    'Since your grandparents gave you that recipe book for Christmas all those years ago, I thought it only fitting to give you a new place to collect, preserve, and share your recipes. I hope this will be a gift not only to you and our family, but to generations to come, so they too can enjoy a little taste of the home you’ve created.',
    'Of all the recipes we’ve collected over the years, perhaps the most important is the one we are still perfecting together—the recipe for an eternal family. And of all its ingredients, surely the greatest is charity. For as the scriptures teach us, “Charity never faileth.”',
    'Kaylee, you complete me. When I look at you and the six wonderful children we’ve been blessed with, I can’t imagine a more beautiful recipe for eternity.',
    'Like the pages of this cookbook, there is still so much of our story left to be written. So many meals to share, little moments to treasure, and memories to make. I look forward to growing old with you, watching our children build homes of their own, and seeing the love you have poured into our family carry on through generations.',
    'Of all the blessings in my life, how grateful I am that I get to share this one with you.',
    'Here’s to a lifetime of loving, learning, and growing together, one day and one recipe at a time. And when a lifetime is not enough, how wonderful it is that we have eternity.',
    'May we always find ourselves side by side, still cooking together until it’s done.',
];

function snapshot(src, alt, caption, tilt) {
    const figure = element('figure', undefined, `about-snap ${tilt}`);
    const picture = element('img');
    picture.src = src;
    picture.alt = alt;
    picture.loading = 'lazy';
    figure.append(element('span', undefined, 'recipe-box-tape'), picture, element('figcaption', caption));
    return figure;
}

export function aboutPage() {
    const page = element('section', undefined, 'about');
    page.append(
        element('h1', 'About This Cookbook'),
        snapshot('images/about/notebook-cover.jpg', 'Kaylee’s original notebook, Recipes, A Cooking Journal', 'Where it all started', 'tilt-left'),
        element('p', 'This cookbook began as one spiral notebook, Recipes, A Cooking Journal: a Christmas gift to Kaylee from Grandma and Grandpa Ostler in 2008.'),
        snapshot('images/about/notebook-inscription.jpg', 'Inside cover: Kaylee Lines. Merry Christmas ’08, G & G Ostler', 'Merry Christmas ’08, from G & G Ostler', 'tilt-right'),
        element('h2', 'The Percival family rule'),
        element('p', 'Till it’s done.', 'about-rule'),
        element('h2', 'For Kaylee'),
    );
    const letter = element('div', undefined, 'about-letter');
    letter.append(...DEDICATION.map((line) => element('p', line)));
    letter.append(element('p', 'With all my love, now and forever,', 'about-closing'), element('p', 'Tim', 'about-signature'), element('p', 'Christmas 2026', 'about-date'));
    page.append(letter);
    return page;
}

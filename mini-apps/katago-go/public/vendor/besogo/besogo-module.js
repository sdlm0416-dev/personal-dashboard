/* BesoGo upstream component subset; MIT Copyright (c) 2015-2018 Ye Wang. See LICENSE. */
const besogo = {};
(function() {
'use strict';

// Color palette
besogo.RED  = '#be0119'; // Darker red (marked variant)
besogo.LRED = '#ff474c'; // Lighter red (auto-marked variant)
besogo.BLUE = '#0165fc'; // Bright blue (last move)
besogo.PURP = '#9a0eea'; // Red + blue (variant + last move)
besogo.GREY = '#929591'; // Between white and black
besogo.GOLD = '#dbb40c'; // Tool selection
besogo.TURQ = '#06c2ac'; // Turqoise (nav selection)

besogo.BLACK_STONES = 4; // Number of black stone images
besogo.WHITE_STONES = 11; // Number of white stone images

// Makes an SVG element with given name and attributes
besogo.svgEl = function(name, attributes) {
    var attr, // Scratch iteration variable
        element = document.createElementNS("http://www.w3.org/2000/svg", name);

    for ( attr in (attributes || {}) ) { // Add attributes if supplied
        if (attributes.hasOwnProperty(attr)) {
            element.setAttribute(attr, attributes[attr]);
        }
    }
    return element;
};

// Makes an SVG group for containing the shadow layer
besogo.svgShadowGroup = function() {
    var group = besogo.svgEl('g'),
        filter = besogo.svgEl('filter', { id: 'blur' }),
        blur = besogo.svgEl('feGaussianBlur', {
            in: 'SourceGraphic',
            stdDeviation: '2'
        });

    filter.appendChild(blur);
    group.appendChild(filter);
    return group;
};

// Makes a stone shadow
besogo.svgShadow = function(x, y) {
    return besogo.svgEl("circle", {
        cx: x,
        cy: y,
        r: 43,
        stroke: 'none',
        fill: 'black',
        opacity: 0.32,
        filter: 'url(#blur)'
    });
};

// Makes a photo realistic stone element
besogo.realStone = function(x, y, color, index) {
    var element;

    if (color < 0) {
        color = 'black' + (index % besogo.BLACK_STONES);
    } else {
        color = 'white' + (index % besogo.WHITE_STONES);
    }
    color = 'img/' + color + '.png';

    element =  besogo.svgEl("image", {
        x: (x - 44),
        y: (y - 44),
        height: 88,
        width: 88
    });
    element.setAttributeNS('http://www.w3.org/1999/xlink', 'href', color);

    return element;
};

// Makes a stone element
besogo.svgStone = function(x, y, color) {
    var className = "besogo-svg-greyStone"; // Grey stone by default

    if (color === -1) { // Black stone
        className = "besogo-svg-blackStone";
    } else if (color === 1) { // White stone
        className = "besogo-svg-whiteStone";
    }

    return besogo.svgEl("circle", {
        cx: x,
        cy: y,
        r: 42,
        'class': className
    });
};

// Makes a circle at (x, y)
besogo.svgCircle = function(x, y, color) {
    return besogo.svgEl("circle", {
        cx: x,
        cy: y,
        r: 27,
        stroke: color,
        "stroke-width": 8,
        fill: "none"
    });
};

// Makes a square at (x, y)
besogo.svgSquare = function(x, y, color) {
    return besogo.svgEl("rect", {
        x: (x - 23),
        y: (y - 23),
        width: 46,
        height: 46,
        stroke: color,
        "stroke-width": 8,
        fill: "none"
    });
};

// Makes an equilateral triangle at (x, y)
besogo.svgTriangle = function(x, y, color) {
    // Approximates an equilateral triangle centered on (x, y)
    var pointString = "" + x + "," + (y - 30) + " " +
        (x - 26) + "," + (y + 15) + " " +
        (x + 26) + "," + (y + 15);

    return besogo.svgEl("polygon", {
        points: pointString,
        stroke: color,
        "stroke-width": 8,
        fill: "none"
    });
};

// Makes an "X" cross at (x, y)
besogo.svgCross = function(x, y, color) {
    var path = "m" + (x - 24) + "," + (y - 24) + "l48,48m0,-48l-48,48";

    return besogo.svgEl("path", {
        d: path,
        stroke: color,
        "stroke-width": 8,
        fill: "none"
    });
};

// Makes an "+" plus sign at (x, y)
besogo.svgPlus = function(x, y, color) {
    var path = "m" + x + "," + (y - 28) + "v56m-28,-28h56";

    return besogo.svgEl("path", {
        d: path,
        stroke: color,
        "stroke-width": 8,
        fill: "none"
    });
};

// Makes a small filled square at (x, y)
besogo.svgBlock = function(x, y, color) {
    return besogo.svgEl("rect", {
        x: x - 18,
        y: y - 18,
        width: 36,
        height: 36,
        stroke: "none",
        "stroke-width": 8,
        fill: color
    });
};

// Makes a label at (x, y)
besogo.svgLabel = function(x, y, color, label) {
    var element,
        size;

    // Trims label to 3 characters
    if (label.length > 3) {
        label = label.slice(0, 2) + '…';
    }

    // Set font size according to label length
    switch(label.length) {
        case 1:
            size = 72;
            break;
        case 2:
            size = 56;
            break;
        case 3:
            size = 36;
            break;
    }

    element = besogo.svgEl("text", {
        x: x,
        y: y,
        dy: ".65ex", // Seems to work for vertically centering these fonts
        "font-size": size,
        "text-anchor": "middle", // Horizontal centering
        "font-family": "Helvetica, Arial, sans-serif",
        fill: color
    });
    element.appendChild( document.createTextNode(label) );

    return element;
};

})(); // END closure

(function() {
'use strict';

// Parent object to hold coordinate system helper functions
besogo.coord = {};

// Null function for no coordinate system
besogo.coord.none = function(sizeX, sizeY) {
    return false;
};

// Western, chess-like, "A1" coordinate system
besogo.coord.western = function(sizeX, sizeY) {
    var labels = { x: [], y: [] }, i;
    for (i = 1; i <= sizeX; i++) {
        labels.x[i] = numberToLetter(i);
    }
    for (i = 1; i <= sizeY; i++) {
        labels.y[i] = (sizeY - i + 1) + '';
    }
    return labels;
};

// Simple purely numeric coordinate system
besogo.coord.numeric = function(sizeX, sizeY) {
    var labels = { x: [], y: [] }, i;
    for (i = 1; i <= sizeX; i++) {
        labels.x[i] = i + '';
    }
    for (i = 1; i <= sizeY; i++) {
        labels.y[i] = i + '';
    }
    return labels;
};

// Pierre Audouard corner-relative coordinate system
besogo.coord.pierre = function(sizeX, sizeY) {
    var labels = { x: [], xb: [], y: [], yb: [] }, i;
    for (i = 1; i <= sizeX / 2; i++) {
        labels.x[i] = 'a' + i;
        labels.x[sizeX - i + 1] = 'b' + i;
        labels.xb[i] = 'd' + i;
        labels.xb[sizeX - i + 1] = 'c' + i;
    }
    if (sizeX % 2) {
        i = Math.ceil(sizeX / 2);
        labels.x[i] = 'a';
        labels.xb[i] = 'c';
    }
    for (i = 1; i <= sizeY / 2; i++) {
        labels.y[i] = 'a' + i;
        labels.y[sizeY - i + 1] = 'd' + i;
        labels.yb[i] = 'b' + i;
        labels.yb[sizeY - i + 1] = 'c' + i;
    }
    if (sizeY % 2) {
        i = Math.ceil(sizeY / 2);
        labels.y[i] = 'd';
        labels.yb[i] = 'b';
    }
    return labels;
};

// Corner-relative, alpha-numeric, coordinate system
besogo.coord.corner = function(sizeX, sizeY) {
    var labels = { x: [], y: [] }, i;
    for (i = 1; i <= sizeX; i++) {
        if (i < (sizeX / 2) + 1) {
            labels.x[i] = numberToLetter(i);
        } else {
            labels.x[i] = (sizeX - i + 1) + '';
        }
    }
    for (i = 1; i <= sizeY; i++) {
        labels.y[i] = (sizeY - i + 1) + '';
        if (i > (sizeY / 2)) {
            labels.y[i] = numberToLetter(sizeY - i + 1);
        } else {
            labels.y[i] = i + '';
        }
    }
    return labels;
};

// Corner-relative, numeric and CJK, coordinate system
besogo.coord.eastcor = function(sizeX, sizeY) {
    var labels = { x: [], y: [] }, i;
    for (i = 1; i <= sizeX; i++) {
        if (i < (sizeX / 2) + 1) {
            labels.x[i] = numberToCJK(i);
        } else {
            labels.x[i] = (sizeX - i + 1) + '';
        }
    }
    for (i = 1; i <= sizeY; i++) {
        labels.y[i] = (sizeY - i + 1) + '';
        if (i > (sizeY / 2)) {
            labels.y[i] = numberToCJK(sizeY - i + 1);
        } else {
            labels.y[i] = i + '';
        }
    }
    return labels;
};

// Eastern, numeric and CJK, coordinate system
besogo.coord.eastern = function(sizeX, sizeY) {
    var labels = { x: [], y: [] }, i;
    for (i = 1; i <= sizeX; i++) {
        labels.x[i] = i + ''; // Columns are numeric
    }
    for (i = 1; i <= sizeY; i++) {
        labels.y[i] = numberToCJK(i);
    }

    return labels;
};

// Helper for converting numeric coord to letter (skipping I)
function numberToLetter(number) {
    return 'ABCDEFGHJKLMNOPQRSTUVWXYZ'.charAt((number - 1) % 25);
}

// Helper for converting numeric coord to CJK symbol
function numberToCJK(number) {
    var label = '',
        cjk = '一二三四五六七八九';

    if (number >= 20) { // 20 and larger
        label = cjk.charAt(number / 10 - 1) + '十';
    } else if (number >= 10) { // 10 through 19
        label = '十';
    }
    if (number % 10) { // Ones digit if non-zero
        label = label + cjk.charAt((number - 1) % 10);
    }
    return label;
}

})(); // END closure

besogo.makeGameRoot = function(sizeX, sizeY) {
    'use strict';
    var BLACK = -1, // Stone state constants
        WHITE = 1, // Equal to -BLACK
        EMPTY = 0, // Any falsy (e.g., undefined) value is also empty

        root = { // Inherited attributes of root node
            blackCaps: 0,
            whiteCaps: 0,
            moveNumber: 0
        };

    // Initializes non-inherited attributes
    function initNode(node, parent) {
        node.parent = parent;
        node.children = [];

        node.move = null;
        node.setupStones = [];
        node.markup = [];
        node.comment = ''; // Comment on this node
    }
    initNode(root, null); // Initialize root node with null parent

    // Plays a move, returns true if successful
    // Set allow to truthy to allow overwrite, suicide and ko
    root.playMove = function(x, y, color, allow) {
        var captures = 0, // Number of captures made by this move
            overwrite = false, // Flags whether move overwrites a stone
            prevMove, // Previous move for ko check
            testBoard, // Copy of board state to test captures, ko, and suicide
            pending, // Pending capture locations
            i; // Scratch iteration variable

        if (!this.isMutable('move')) {
            return false; // Move fails if node is immutable
        }

        if (!color) { // Falsy color indicates auto-color
            color = this.nextMove();
        }

        if (x < 1 || y < 1 || x > sizeX || y > sizeY) {
            this.move = { // Register as pass move if out of bounds
                x: 0, y: 0, // Log pass as position (0, 0)
                color: color,
                captures: 0, // Pass never captures
                overwrite: false // Pass is never an overwrite
            };
            this.lastMove = color; // Store color of last move
            this.moveNumber++; // Increment move number
            return true; // Pass move successful
        }

        if (this.getStone(x, y)) { // Check for overwrite
            if (!allow) {
                return false; // Reject overwrite move if not allowed
            }
            overwrite = true; // Otherwise, flag overwrite and proceed
        }

        testBoard = Object.create(this); // Copy board state (no need to initialize)
        pending = []; // Initialize pending capture array

        setStone(testBoard, x, y, color); // Place the move stone

        // Check for captures of surrounding chains
        captureStones(testBoard, x - 1, y, color, pending);
        captureStones(testBoard, x + 1, y, color, pending);
        captureStones(testBoard, x, y - 1, color, pending);
        captureStones(testBoard, x, y + 1, color, pending);

        captures = pending.length; // Capture count

        prevMove = this.parent ? this.parent.move : null; // Previous move played
        if (!allow && prevMove && // If previous move exists, ...
            prevMove.color === -color && // was of the opposite color, ...
            prevMove.overwrite === false && // not an overwrite, ...
            prevMove.captures === 1 && // captured exactly one stone, and if ...
            captures === 1 && // this move captured exactly one stone at the location ...
            !testBoard.getStone(prevMove.x, prevMove.y) ) { // of the previous move
                return false; // Reject ko move if not allowed
        }

        if (captures === 0) { // Check for suicide if nothing was captured
            captureStones(testBoard, x, y, -color, pending); // Invert color for suicide check
            captures = -pending.length; // Count suicide as negative captures
            if (captures < 0 && !allow) {
                return false; // Reject suicidal move if not allowed
            }
        }

        if (color * captures < 0) { // Capture by black or suicide by white
            this.blackCaps += Math.abs(captures); // Tally captures for black
        } else { // Capture by white or suicide by black
            this.whiteCaps += Math.abs(captures); // Tally captures for white
        }

        setStone(this, x, y, color); // Place the stone
        for (i = 0; i < pending.length; i++) { // Remove the captures
            setStone(this, pending[i].x, pending[i].y, EMPTY);
        }

        this.move = { // Log the move
            x: x, y: y,
            color: color,
            captures: captures,
            overwrite: overwrite
        };
        this.lastMove = color; // Store color of last move
        this.moveNumber++; // Increment move number
        return true;
    }; // END func root.playMove

    // Check for and perform capture of opposite color chain at (x, y)
    function captureStones(board, x, y, color, captures) {
        var pending = [],
            i; // Scratch iteration variable

        if ( !recursiveCapture(board, x, y, color, pending) ) { // Captured chain found
            for (i = 0; i < pending.length; i++) { // Remove captured stones
                setStone(board, pending[i].x, pending[i].y, EMPTY);
                captures.push(pending[i]);
            }
        }
    }

    // Recursively builds a chain of pending captures starting from (x, y)
    // Stops and returns true if chain has liberties
    function recursiveCapture(board, x, y, color, pending) {
        var i; // Scratch iteration variable

        if (x < 1 || y < 1 || x > sizeX || y > sizeY) {
            return false; // Stop if out of bounds
        }
        if (board.getStone(x, y) === color) {
            return false; // Stop if other color found
        }
        if (!board.getStone(x, y)) {
            return true; // Stop and signal that liberty was found
        }
        for (i = 0; i < pending.length; i++) {
            if (pending[i].x === x && pending[i].y === y) {
                return false; // Stop if already in pending captures
            }
        }

        pending.push({ x: x, y: y }); // Add new stone into chain of pending captures

        // Recursively check for liberties and expand chain
        if (recursiveCapture(board, x - 1, y, color, pending) ||
            recursiveCapture(board, x + 1, y, color, pending) ||
            recursiveCapture(board, x, y - 1, color, pending) ||
            recursiveCapture(board, x, y + 1, color, pending)) {
                return true; // Stop and signal liberty found in subchain
        }
        return false; // Otherwise, no liberties found
    }

    // Get next to move
    root.nextMove = function() {
        var x, y, count = 0;
        if (this.lastMove) { // If a move has been played
            return -this.lastMove; // Then next is opposite of last move
        } else { // No moves have been played
            for (x = 1; x <= sizeX; x++) {
                for (y = 1; y <= sizeY; y++) {
                    // Counts up difference between black and white set stones
                    count += this.getStone(x, y);
                }
            }
            // White's turn if strictly more black stones are set
            return (count < 0) ? WHITE : BLACK;
        }
    };

    // Places a setup stone, returns true if successful
    root.placeSetup = function(x, y, color) {
        var prevColor = (this.parent && this.parent.getStone(x, y)) || EMPTY;

        if (x < 1 || y < 1 || x > sizeX || y > sizeY) {
            return false; // Do not allow out of bounds setup
        }
        if (!this.isMutable('setup') || this.getStone(x, y) === color) {
            // Prevent setup changes in immutable node or quit early if no change
            return false;
        }

        setStone(this, x, y, color); // Place the setup stone
        this.setupStones[ fromXY(x, y) ] = color - prevColor; // Record the necessary change
        return true;
    };

    // Adds markup, returns true if successful
    root.addMarkup = function(x, y, mark) {
        if (x < 1 || y < 1 || x > sizeX || y > sizeY) {
            return false; // Do not allow out of bounds markup
        }
        if (this.getMarkup(x, y) === mark) { // Quit early if no change to make
            return false;
        }
        this.markup[ fromXY(x, y) ] = mark;
        return true;
    };

    // Returns the stone status of the given position
    root.getStone = function(x, y) {
        return this['board' + x + '-' + y] || EMPTY;
    };

    // Directly sets the stone state for the given game node
    function setStone(node, x, y, color) {
        node['board' + x + '-' + y] = color;
    }

    // Gets the setup stone placed at (x, y), returns false if none
    root.getSetup = function(x, y) {
        if (!this.setupStones[ fromXY(x, y) ]) { // No setup stone placed
            return false;
        } else { // Determine net effect of setup stone
            switch(this.getStone(x, y)) {
                case EMPTY:
                    return 'AE';
                case BLACK:
                    return 'AB';
                case WHITE:
                    return 'AW';
            }
        }
    };

    // Gets the markup at (x, y)
    root.getMarkup = function(x, y) {
        return this.markup[ fromXY(x, y) ] || EMPTY;
    };

    // Determines the type of this node
    root.getType = function() {
        var i;

        if (this.move) { // Logged move implies move node
            return 'move';
        }

        for (i = 0; i < this.setupStones.length; i++) {
            if (this.setupStones[i]) { // Any setup stones implies setup node
                return 'setup';
            }
        }

        return 'empty'; // Otherwise, "empty" (neither move nor setup)
    };

    // Checks if this node can be modified by a 'type' action
    root.isMutable = function(type) {
        // Can only add a move to an empty node with no children
        if (type === 'move' && this.getType() === 'empty' && this.children.length === 0) {
            return true;
        }
        // Can only add setup stones to a non-move node with no children
        if (type === 'setup' && this.getType() !== 'move' && this.children.length === 0) {
            return true;
        }
        return false;
    };

    // Gets siblings of this node
    root.getSiblings = function() {
        return (this.parent && this.parent.children) || [];
    };

    // Makes a child node of this node, but does NOT add it to children
    root.makeChild = function() {
        var child = Object.create(this); // Child inherits properties
        initNode(child, this); // Initialize other properties

        return child;
    };

    // Adds a child to this node
    root.addChild = function(child) {
        this.children.push(child);
    };

    // Remove child node from this node, returning false if failed
    root.removeChild = function(child) {
        var i = this.children.indexOf(child);
        if (i !== -1) {
            this.children.splice(i, 1);
            return true;
        }
        return false;
    };

    // Raises child variation to a higher precedence
    root.promote = function(child) {
        var i = this.children.indexOf(child);
        if (i > 0) { // Child exists and not already first
            this.children[i] = this.children[i - 1];
            this.children[i - 1] = child;
            return true;
        }
        return false;
    };

    // Drops child variation to a lower precedence
    root.demote = function(child) {
        var i = this.children.indexOf(child);
        if (i !== -1 && i < this.children.length - 1) { // Child exists and not already last
            this.children[i] = this.children[i + 1];
            this.children[i + 1] = child;
            return true;
        }
        return false;
    };

    // Gets board size
    root.getSize = function() {
        return { x: sizeX, y: sizeY };
    };

    // Convert (x, y) coordinates to linear index
    function fromXY(x, y) {
        return (x - 1) * sizeY + (y - 1);
    }

    return root;
};

besogo.makeEditor = function(sizeX, sizeY) {
    'use strict';
    // Creates an associated game state tree
    var root = besogo.makeGameRoot(sizeX, sizeY),
        current = root, // Navigation cursor

        listeners = [], // Listeners of general game/editor state changes

        // Enumeration of editor tools/modes
        TOOLS = ['navOnly', // read-only navigate mode
            'auto', // auto-mode: navigate or auto-play color
            'playB', // play black stone
            'playW', // play white stone
            'addB', // setup black stone
            'addW', // setup white stone
            'addE', // setup empty stone
            'clrMark', // remove markup
            'circle', // circle markup
            'square', // square markup
            'triangle', // triangle markup
            'cross', // "X" cross markup
            'block', // filled square markup
            'label'], // label markup
        tool = 'auto', // Currently active tool (default: auto-mode)
        label = "1", // Next label that will be applied

        navHistory = [], // Navigation history

        gameInfo = {}, // Game info properties

        // Order of coordinate systems
        COORDS = 'none numeric western eastern pierre corner eastcor'.split(' '),
        coord = 'none', // Selected coordinate system

        // Variant style: even/odd - children/siblings, <2 - show auto markup for variants
        variantStyle = 0; // 0-3, 0 is default

    return {
        addListener: addListener,
        click: click,
        nextNode: nextNode,
        prevNode: prevNode,
        nextSibling: nextSibling,
        prevBranchPoint: prevBranchPoint,
        toggleCoordStyle: toggleCoordStyle,
        getCoordStyle: getCoordStyle,
        setCoordStyle: setCoordStyle,
        toggleVariantStyle: toggleVariantStyle,
        getVariantStyle: getVariantStyle,
        setVariantStyle: setVariantStyle,
        getGameInfo: getGameInfo,
        setGameInfo: setGameInfo,
        setComment: setComment,
        getTool: getTool,
        setTool: setTool,
        getLabel: getLabel,
        setLabel: setLabel,
        getVariants: getVariants, // Returns variants of current node
        getCurrent: getCurrent,
        setCurrent: setCurrent,
        cutCurrent: cutCurrent,
        promote: promote,
        demote: demote,
        getRoot: getRoot,
        loadRoot: loadRoot // Loads new game state
    };

    // Returns the active tool
    function getTool() {
        return tool;
    }

    // Sets the active tool, returns false if failed
    function setTool(set) {
        // Toggle label mode if already label tool already selected
        if (set === 'label' && set === tool) {
            if ( /^-?\d+$/.test(label) ) { // If current label is integer
                setLabel('A'); // Toggle to characters
            } else {
                setLabel('1'); // Toggle back to numbers
            }
            return true; // Notification already handled by setLabel
        }
        // Set the tool only if in list and actually changed
        if (TOOLS.indexOf(set) !== -1 && tool !== set) {
            tool = set;
            notifyListeners({ tool: tool, label: label }); // Notify tool change
            return true;
        }
        return false;
    }

    // Gets the next label to apply
    function getLabel() {
        return label;
    }

    // Sets the next label to apply and sets active tool to label
    function setLabel(set) {
        if (typeof set === 'string') {
            set = set.replace(/\s/g, ' ').trim(); // Convert all whitespace to space and trim
            label = set || "1"; // Default to "1" if empty string
            tool = 'label'; // Also change current tool to label
            notifyListeners({ tool: tool, label: label }); // Notify tool/label change
        }
    }

    // Toggle the coordinate style
    function toggleCoordStyle() {
        coord = COORDS[(COORDS.indexOf(coord) + 1) % COORDS.length];
        notifyListeners({ coord: coord });
    }

    // Gets the current coordinate style
    function getCoordStyle() {
        return coord;
    }

    // Sets the coordinate system style
    function setCoordStyle(setCoord) {
        if (besogo.coord[setCoord]) {
            coord = setCoord;
            notifyListeners({ coord: setCoord });
        }
    }

    // Toggles the style for showing variants
    function toggleVariantStyle(toggleShow) {
        var childStyle = variantStyle % 2, // 0: children, 1: siblings
            showStyle = variantStyle - childStyle; // 0: show auto-markup, 2: hide
        if (toggleShow) { // Truthy input toggles showing of auto-markup
            showStyle = (showStyle + 2) % 4; // 0 => 2 or 2 => 0
        } else { // Falsy input toggles child vs sibling style
            childStyle = (childStyle + 1) % 2; // 0 => 1 or 1 => 0
        }
        variantStyle = childStyle + showStyle;
        notifyListeners({ variantStyle: variantStyle, markupChange: true });
    }

    // Returns the variant style
    function getVariantStyle() {
        return variantStyle;
    }

    // Directly sets the variant style
    function setVariantStyle(style) {
        if (style === 0 || style === 1 || style === 2 || style === 3) {
            variantStyle = style;
            notifyListeners({ variantStyle: variantStyle, markupChange: true });
        }
    }

    function getGameInfo() {
        return gameInfo;
    }

    function setGameInfo(info, id) {
        if (id) {
            gameInfo[id] = info;
        } else {
            gameInfo = info;
        }
        notifyListeners({ gameInfo: gameInfo });
    }

    function setComment(text) {
        text = text.trim(); // Trim whitespace and standardize line breaks
        text = text.replace(/\r\n/g,'\n').replace(/\n\r/g,'\n').replace(/\r/g,'\n');
        text.replace(/\f\t\v\u0085\u00a0/g,' '); // Convert other whitespace to space
        current.comment = text;
        notifyListeners({ comment: text });
    }

    // Returns variants of the current node according to the set style
    function getVariants() {
        if (variantStyle >= 2) { // Do not show variants if style >= 2
            return [];
        }
        if (variantStyle === 1) { // Display sibling variants
            // Root node does not have parent nor siblings
            return current.parent ? current.parent.children : [];
        }
        return current.children; // Otherwise, style must be 0, display child variants
    }

    // Returns the currently active node in the game state tree
    function getCurrent() {
        return current;
    }

    // Returns the root of the game state tree
    function getRoot() {
        return root;
    }

    function loadRoot(load) {
        root = load;
        current = load;
        notifyListeners({ treeChange: true, navChange: true, stoneChange: true });
    }

    // Navigates forward num nodes (to the end if num === -1)
    function nextNode(num) {
        if (current.children.length === 0) { // Check if no children
            return false; // Do nothing if no children (avoid notification)
        }
        while (current.children.length > 0 && num !== 0) {
            if (navHistory.length) { // Non-empty navigation history
                current = navHistory.pop();
            } else { // Empty navigation history
                current = current.children[0]; // Go to first child
            }
            num--;
        }
        // Notify listeners of navigation (with no tree edits)
        notifyListeners({ navChange: true }, true); // Preserve history
    }

    // Navigates backward num nodes (to the root if num === -1)
    function prevNode(num) {
        if (current.parent === null) { // Check if root
            return false; // Do nothing if already at root (avoid notification)
        }
        while (current.parent && num !== 0) {
            navHistory.push(current); // Save current into navigation history
            current = current.parent;
            num--;
        }
        // Notify listeners of navigation (with no tree edits)
        notifyListeners({ navChange: true }, true); // Preserve history
    }

    // Cyclically switches through siblings
    function nextSibling(change) {
        var siblings,
            i = 0;

        if (current.parent) {
            siblings = current.parent.children;

            // Exit early if only child
            if (siblings.length === 1) {
                return;
            }

            // Find index of current amongst siblings
            i = siblings.indexOf(current);

            // Apply change cyclically
            i = (i + change) % siblings.length;
            if (i < 0) {
                i += siblings.length;
            }

            current = siblings[i];
            // Notify listeners of navigation (with no tree edits)
            notifyListeners({ navChange: true });
        }
    }

    // Return to the previous branch point
    function prevBranchPoint(change) {
        if ( current.parent === null ) { // Check if root
          return false; // Do nothing if already at root
        }

        navHistory.push(current); // Save starting position in case we do not find a branch point

        while ( current.parent && current.parent.children.length === 1 ) { // Traverse backwards until we find a sibling
            current = current.parent;
        }

        if ( current.parent ) {
            current = current.parent;
            notifyListeners({ navChange: true });
        } else {
            current = navHistory.pop(current);
            return false;
        }

    }

    // Sets the current node
    function setCurrent(node) {
        if (current !== node) {
            current = node;
            // Notify listeners of navigation (with no tree edits)
            notifyListeners({ navChange: true });
        }
    }

    // Removes current branch from the tree
    function cutCurrent() {
        var parent = current.parent;
        if (tool === 'navOnly') {
            return; // Tree editing disabled in navOnly mode
        }
        if (parent) {
            if (confirm("Delete this branch?") === true) {
                parent.removeChild(current);
                current = parent;
                // Notify navigation and tree edited
                notifyListeners({ treeChange: true, navChange: true });
            }
        }
    }

    // Raises current variation to a higher precedence
    function promote() {
        if (tool === 'navOnly') {
            return; // Tree editing disabled in navOnly mode
        }
        if (current.parent && current.parent.promote(current)) {
            notifyListeners({ treeChange: true }); // Notify tree edited
        }
    }

    // Drops current variation to a lower precedence
    function demote() {
        if (tool === 'navOnly') {
            return; // Tree editing disabled in navOnly mode
        }
        if (current.parent && current.parent.demote(current)) {
            notifyListeners({ treeChange: true }); // Notify tree edited
        }
    }

    // Handle click with application of selected tool
    function click(i, j, ctrlKey, shiftKey) {
        switch(tool) {
            case 'navOnly':
                navigate(i, j, shiftKey);
                break;
            case 'auto':
                if (!navigate(i, j, shiftKey) && !shiftKey) { // Try to navigate to (i, j)
                    playMove(i, j, 0, ctrlKey); // Play auto-color move if navigate fails
                }
                break;
            case 'playB':
                playMove(i, j, -1, ctrlKey); // Black move
                break;
            case 'playW':
                playMove(i, j, 1, ctrlKey); // White move
                break;
            case 'addB':
                if (ctrlKey) {
                    playMove(i, j, -1, true); // Play black
                } else {
                    placeSetup(i, j, -1); // Set black
                }
                break;
            case 'addW':
                if (ctrlKey) {
                    playMove(i, j, 1, true); // Play white
                } else {
                    placeSetup(i, j, 1); // Set white
                }
                break;
            case 'addE':
                placeSetup(i, j, 0);
                break;
            case 'clrMark':
                setMarkup(i, j, 0);
                break;
            case 'circle':
                setMarkup(i, j, 1);
                break;
            case 'square':
                setMarkup(i, j, 2);
                break;
            case 'triangle':
                setMarkup(i, j, 3);
                break;
            case 'cross':
                setMarkup(i, j, 4);
                break;
            case 'block':
                setMarkup(i, j, 5);
                break;
            case 'label':
                setMarkup(i, j, label);
                break;
        }
    }

    // Navigates to child with move at (x, y), searching tree if shift key pressed
    // Returns true is successful, false if not
    function navigate(x, y, shiftKey) {
        var i, move,
            children = current.children;

        // Look for move across children
        for (i = 0; i < children.length; i++) {
            move = children[i].move;
            if (shiftKey) { // Search for move in branch
                if (jumpToMove(x, y, children[i])) {
                    return true;
                }
            } else if (move && move.x === x && move.y === y) {
                current = children[i]; // Navigate to child if found
                notifyListeners({ navChange: true }); // Notify navigation (with no tree edits)
                return true;
            }
        }

        if (shiftKey && jumpToMove(x, y, root, current)) {
            return true;
        }
        return false;
    }

    // Recursive function for jumping to move with depth-first search
    function jumpToMove(x, y, start, end) {
        var i, move,
            children = start.children;

        if (end && end === start) {
            return false;
        }

        move = start.move;
        if (move && move.x === x && move.y === y) {
            current = start;
            notifyListeners({ navChange: true }); // Notify navigation (with no tree edits)
            return true;
        }

        for (i = 0; i < children.length; i++) {
            if (jumpToMove(x, y, children[i], end)) {
                return true;
            }
        }
        return false;
    }

    // Plays a move at the given color and location
    // Set allowAll to truthy to allow illegal moves
    function playMove(i, j, color, allowAll) {
        var next;
        // Check if current node is immutable or root
        if ( !current.isMutable('move') || !current.parent ) {
            next = current.makeChild(); // Create a new child node
            if (next.playMove(i, j, color, allowAll)) { // Play in new node
                // Keep (add to game state tree) only if move succeeds
                current.addChild(next);
                current = next;
                // Notify tree change, navigation, and stone change
                notifyListeners({ treeChange: true, navChange: true, stoneChange: true });
            }
        // Current node is mutable and not root
        } else if(current.playMove(i, j, color, allowAll)) { // Play in current
            // Only need to update if move succeeds
            notifyListeners({ stoneChange: true }); // Stones changed
        }
    }

    // Places a setup stone at the given color and location
    function placeSetup(i, j, color) {
        var next;
        if (color === current.getStone(i, j)) { // Compare setup to current
            if (color !== 0) {
                color = 0; // Same as current indicates removal desired
            } else { // Color and current are both empty
                return; // No change if attempting to set empty to empty
            }
        }
        // Check if current node can accept setup stones
        if (!current.isMutable('setup')) {
            next = current.makeChild(); // Create a new child node
            if (next.placeSetup(i, j, color)) { // Place setup stone in new node
                // Keep (add to game state tree) only if change occurs
                current.addChild(next);
                current = next;
                // Notify tree change, navigation, and stone change
                notifyListeners({ treeChange: true, navChange: true, stoneChange: true });
            }
        } else if(current.placeSetup(i, j, color)) { // Try setup in current
            // Only need to update if change occurs
            notifyListeners({ stoneChange: true }); // Stones changed
        }
    }

    // Sets the markup at the given location and place
    function setMarkup(i, j, mark) {
        var temp; // For label incrementing
        if (mark === current.getMarkup(i, j)) { // Compare mark to current
            if (mark !== 0) {
                mark = 0; // Same as current indicates removal desired
            } else { // Mark and current are both empty
                return; // No change if attempting to set empty to empty
            }
        }
        if (current.addMarkup(i, j, mark)) { // Try to add the markup
            if (typeof mark === 'string') { // If markup is a label, increment the label
                if (/^-?\d+$/.test(mark)) { // Integer number label
                    temp = +mark; // Convert to number
                    // Increment and convert back to string
                    setLabel( "" + (temp + 1) );
                } else if ( /[A-Za-z]$/.test(mark) ) { // Ends with [A-Za-z]
                    // Get the last character in the label
                    temp = mark.charAt(mark.length - 1);
                    if (temp === 'z') { // Cyclical increment
                        temp = 'A'; // Move onto uppercase letters
                    } else if (temp === 'Z') {
                        temp = 'a'; // Move onto lowercase letters
                    } else {
                        temp = String.fromCharCode(temp.charCodeAt() + 1);
                    }
                    // Replace last character of label with incremented char
                    setLabel( mark.slice(0, mark.length - 1) + temp );
                }
            }
            notifyListeners({ markupChange: true }); // Notify markup change
        }
    }

    // Adds a listener (by call back func) that will be notified on game/editor state changes
    function addListener(listener) {
        listeners.push(listener);
    }

    // Notify listeners with the given message object
    //  Data sent to listeners:
    //    tool: changed tool selection
    //    label: changed next label
    //    coord: changed coordinate system
    //    variantStyle: changed variant style
    //    gameInfo: changed game info
    //    comment: changed comment in current node
    //  Flags sent to listeners:
    //    treeChange: nodes added or removed from tree
    //    navChange: current switched to different node
    //    stoneChange: stones modified in current node
    //    markupChange: markup modified in current node
    function notifyListeners(msg, keepHistory) {
        var i;
        if (!keepHistory && msg.navChange) {
            navHistory = []; // Clear navigation history
        }
        for (i = 0; i < listeners.length; i++) {
            listeners[i](msg);
        }
    }
};

besogo.makeBoardDisplay = function(container, editor) {
    'use strict';
    var CELL_SIZE = 88, // Including line width
        COORD_MARGIN = 75, // Margin for coordinate labels
        EXTRA_MARGIN = 6, // Extra margin on the edge of board
        BOARD_MARGIN, // Total board margin

        // Board size parameters
        sizeX = editor.getCurrent().getSize().x,
        sizeY = editor.getCurrent().getSize().y,

        svg, // Holds the overall board display SVG element
        stoneGroup, // Group for stones
        markupGroup, // Group for markup
        hoverGroup, // Group for hover layer
        markupLayer, // Array of markup layer elements
        hoverLayer, // Array of hover layer elements

        randIndex, // Random index for stone images

        TOUCH_FLAG = false; // Flag for touch interfaces

    initializeBoard(editor.getCoordStyle()); // Initialize SVG element and draw the board
    container.appendChild(svg); // Add the SVG element to the document
    editor.addListener(update); // Register listener to handle editor/game state updates
    redrawAll(editor.getCurrent()); // Draw stones, markup and hover layer

    // Set listener to detect touch interfaces
    container.addEventListener('touchstart', setTouchFlag);

    // Function for setting the flag for touch interfaces
    function setTouchFlag () {
        TOUCH_FLAG = true; // Set flag to prevent needless function calls
        hoverLayer = []; // Drop hover layer references, kills events
        svg.removeChild(hoverGroup); // Remove hover group from SVG
        // Remove self when done
        container.removeEventListener('touchstart', setTouchFlag);
    }

    // Initializes the SVG and draws the board
    function initializeBoard(coord) {
        drawBoard(coord); // Initialize the SVG element and draw the board

        stoneGroup = besogo.svgEl("g");
        markupGroup = besogo.svgEl("g");

        svg.appendChild(stoneGroup); // Add placeholder group for stone layer
        svg.appendChild(markupGroup); // Add placeholder group for markup layer

        if (!TOUCH_FLAG) {
            hoverGroup = besogo.svgEl("g");
            svg.appendChild(hoverGroup);
        }

        addEventTargets(); // Add mouse event listener layer

        if (editor.REAL_STONES) { // Generate index for realistic stone images
            randomizeIndex();
        }
    }

    // Callback for board display redraws
    function update(msg) {
        var current = editor.getCurrent(),
            currentSize = current.getSize(),
            reinit = false, // Board redraw flag
            oldSvg = svg;

        // Check if board size has changed
        if (currentSize.x !== sizeX || currentSize.y !== sizeY || msg.coord) {
            sizeX = currentSize.x;
            sizeY = currentSize.y;
            initializeBoard(msg.coord || editor.getCoordStyle()); // Reinitialize board
            container.replaceChild(svg, oldSvg);
            reinit = true; // Flag board redrawn
        }

        // Redraw stones only if needed
        if (reinit || msg.navChange || msg.stoneChange) {
            redrawStones(current);
            redrawMarkup(current);
            redrawHover(current);
        } else if (msg.markupChange || msg.treeChange) {
            redrawMarkup(current);
            redrawHover(current);
        } else if (msg.tool || msg.label) {
            redrawHover(current);
        }
    }

    function redrawAll(current) {
        redrawStones(current);
        redrawMarkup(current);
        redrawHover(current);
    }

    // Initializes the SVG element and draws the board
    function drawBoard(coord) {
        var boardWidth,
            boardHeight,
            string = "", // Path string for inner board lines
            i; // Scratch iteration variable

        BOARD_MARGIN = (coord === 'none' ? 0 : COORD_MARGIN) + EXTRA_MARGIN;
        boardWidth = 2*BOARD_MARGIN + sizeX*CELL_SIZE;
        boardHeight = 2*BOARD_MARGIN + sizeY*CELL_SIZE;

        svg = besogo.svgEl("svg", { // Initialize the SVG element
            width: "100%",
            height: "100%",
            viewBox: "0 0 " + boardWidth + " " + boardHeight
        });

        svg.appendChild(besogo.svgEl("rect", { // Fill background color
            width: boardWidth,
            height: boardHeight,
            'class': 'besogo-svg-board'
        }) );

        svg.appendChild(besogo.svgEl("rect", { // Draw outer square of board
            width: CELL_SIZE*(sizeX - 1),
            height: CELL_SIZE*(sizeY - 1),
            x: svgPos(1),
            y: svgPos(1),
            'class': 'besogo-svg-lines'
        }) );

        for (i = 2; i <= (sizeY - 1); i++) { // Horizontal inner lines
            string += "M" + svgPos(1) + "," + svgPos(i) + "h" + CELL_SIZE*(sizeX - 1);
        }
        for (i = 2; i <= (sizeX - 1); i++) { // Vertical inner lines
            string += "M" + svgPos(i) + "," + svgPos(1) + "v" + CELL_SIZE*(sizeY - 1);
        }
        svg.appendChild( besogo.svgEl("path", { // Draw inner lines of board
            d: string,
            'class': 'besogo-svg-lines'
        }) );

        drawHoshi(); // Draw the hoshi points
        if (coord !== 'none') {
            drawCoords(coord); // Draw the coordinate labels
        }
    }

    // Draws coordinate labels on the board
    function drawCoords(coord) {
        var labels = besogo.coord[coord](sizeX, sizeY),
            labelXa = labels.x, // Top edge labels
            labelXb = labels.xb || labels.x, // Bottom edge
            labelYa = labels.y, // Left edge
            labelYb = labels.yb || labels.y, // Right edge
            shift = COORD_MARGIN + 10,
            i, x, y; // Scratch iteration variable

        for (i = 1; i <= sizeX; i++) { // Draw column coordinate labels
            x = svgPos(i);
            drawCoordLabel(x, svgPos(1) - shift, labelXa[i]);
            drawCoordLabel(x, svgPos(sizeY) + shift, labelXb[i]);
        }

        for (i = 1; i <= sizeY; i++) { // Draw row coordinate labels
            y = svgPos(i);
            drawCoordLabel(svgPos(1) - shift, y, labelYa[i]);
            drawCoordLabel(svgPos(sizeX) + shift, y, labelYb[i]);
        }

        function drawCoordLabel(x, y, label) {
            var element = besogo.svgEl("text", {
                x: x,
                y: y,
                dy: ".65ex", // Seems to work for vertically centering these fonts
                "font-size": 32,
                "text-anchor": "middle", // Horizontal centering
                "font-family": "Helvetica, Arial, sans-serif",
                fill: 'black'
            });
            element.appendChild( document.createTextNode(label) );
            svg.appendChild(element);
        }
    }

    // Draws hoshi onto the board at procedurally generated locations
    function drawHoshi() {
        var cx, cy, // Center point calculation
            pathStr = ""; // Path string for drawing star points

        if (sizeX % 2 && sizeY % 2) { // Draw center hoshi if both dimensions are odd
            cx = (sizeX - 1)/2 + 1; // Calculate the center of the board
            cy = (sizeY - 1)/2 + 1;
            drawStar(cx, cy);

            if (sizeX >= 17 && sizeY >= 17) { // Draw side hoshi if at least 17x17 and odd
                drawStar(4, cy);
                drawStar(sizeX - 3, cy);
                drawStar(cx, 4);
                drawStar(cx, sizeY - 3);
            }
        }

        if (sizeX >= 11 && sizeY >= 11) { // Corner hoshi at (4, 4) for larger sizes
            drawStar(4, 4);
            drawStar(4, sizeY - 3);
            drawStar(sizeX - 3, 4);
            drawStar(sizeX - 3, sizeY - 3);
        } else if (sizeX >= 8 && sizeY >= 8) { // Corner hoshi at (3, 3) for medium sizes
            drawStar(3, 3);
            drawStar(3, sizeY - 2);
            drawStar(sizeX - 2, 3);
            drawStar(sizeX - 2, sizeY - 2);
        } // No corner hoshi for smaller sizes

        if (pathStr) { // Only need to add if hoshi drawn
            svg.appendChild( besogo.svgEl('path', { // Drawing circles via path points
                d: pathStr, // Hack to allow radius adjustment via stroke-width
                'stroke-linecap': 'round', // Makes the points round
                'class': 'besogo-svg-hoshi'
            }) );
        }

        function drawStar(i, j) { // Extend path string to draw star point
            pathStr += "M" + svgPos(i) + ',' + svgPos(j) + 'l0,0'; // Draws a point
        }
    }

    // Remakes the randomized index for stone images
    function randomizeIndex() {
        var maxIndex = besogo.BLACK_STONES * besogo.WHITE_STONES,
            i, j;

        randIndex = [];
        for (i = 1; i <= sizeX; i++) {
            for (j = 1; j <= sizeY; j++) {
                randIndex[fromXY(i, j)] = Math.floor(Math.random() * maxIndex);
            }
        }
    }

    // Adds a grid of squares to register mouse events
    function addEventTargets() {
        var element,
            i, j;

        for (i = 1; i <= sizeX; i++) {
            for (j = 1; j <= sizeY; j++) {
                element = besogo.svgEl("rect", { // Make a transparent event target
                    x: svgPos(i) - CELL_SIZE/2,
                    y: svgPos(j) - CELL_SIZE/2,
                    width: CELL_SIZE,
                    height: CELL_SIZE,
                    opacity: 0
                });

                // Add event listeners, using closures to decouple (i, j)
                element.addEventListener("click", handleClick(i, j));

                if (!TOUCH_FLAG) { // Skip hover listeners for touch interfaces
                    element.addEventListener("mouseover", handleOver(i, j));
                    element.addEventListener("mouseout", handleOut(i, j));
                }

                svg.appendChild(element);
            }
        }
    }

    function handleClick(i, j) { // Returns function for click handling
        return function(event) {
            // Call click handler in editor
            editor.click(i, j, event.ctrlKey, event.shiftKey);
            if(!TOUCH_FLAG) {
                (handleOver(i, j))(); // Ensures that any updated tool is visible
            }
        };
    }
    function handleOver(i, j) { // Returns function for mouse over
        return function() {
            var element = hoverLayer[ fromXY(i, j) ];
            if (element) { // Make tool action visible on hover over
                element.setAttribute('visibility', 'visible');
            }
        };
    }
    function handleOut(i, j) { // Returns function for mouse off
        return function() {
            var element = hoverLayer[ fromXY(i, j) ];
            if (element) { // Make tool action invisible on hover off
                element.setAttribute('visibility', 'hidden');
            }
        };
    }

    // Redraws the stones
    function redrawStones(current) {
        var group = besogo.svgEl("g"), // New stone layer group
            shadowGroup, // Group for shadow layer
            i, j, x, y, color; // Scratch iteration variables

        if (editor.SHADOWS) { // Add group for shawdows
            shadowGroup = besogo.svgShadowGroup();
            group.appendChild(shadowGroup);
        }

        for (i = 1; i <= sizeX; i++) {
            for (j = 1; j <= sizeY; j++) {
                color = current.getStone(i, j);
                if (color) {
                    x = svgPos(i);
                    y = svgPos(j);

                    if (editor.REAL_STONES) { // Realistic stone
                        group.appendChild(besogo.realStone(x, y, color, randIndex[fromXY(i, j)]));
                    } else { // SVG stone
                        group.appendChild(besogo.svgStone(x, y, color));
                    }

                    if (editor.SHADOWS) { // Draw shadows
                        shadowGroup.appendChild(besogo.svgShadow(x - 2, y - 4));
                        shadowGroup.appendChild(besogo.svgShadow(x + 2, y + 4));
                    }
                }
            }
        }

        svg.replaceChild(group, stoneGroup); // Replace the stone group
        stoneGroup = group;
    }

    // Redraws the markup
    function redrawMarkup(current) {
        var element, i, j, x, y, // Scratch iteration variables
            group = besogo.svgEl("g"), // Group holding markup layer elements
            lastMove = current.move,
            variants = editor.getVariants(),
            mark, // Scratch mark state {0, 1, 2, 3, 4, 5}
            stone, // Scratch stone state {0, -1, 1}
            color; // Scratch color string

        markupLayer = []; // Clear the references to the old layer

        for (i = 1; i <= sizeX; i++) {
            for (j = 1; j <= sizeY; j++) {
                mark = current.getMarkup(i, j);
                if (mark) {
                    x = svgPos(i);
                    y = svgPos(j);
                    stone = current.getStone(i, j);
                    color = (stone === -1) ? "white" : "black"; // White on black
                    if (lastMove && lastMove.x === i && lastMove.y === j) {
                        // Mark last move blue or violet if also a variant
                        color = checkVariants(variants, current, i, j) ?
                            besogo.PURP : besogo.BLUE;
                    } else if (checkVariants(variants, current, i, j)) {
                        color = besogo.RED; // Natural variant marks are red
                    }
                    if (typeof mark === 'number') { // Markup is a basic shape
                        switch(mark) {
                            case 1:
                                element = besogo.svgCircle(x, y, color);
                                break;
                            case 2:
                                element = besogo.svgSquare(x, y, color);
                                break;
                            case 3:
                                element = besogo.svgTriangle(x, y, color);
                                break;
                            case 4:
                                element = besogo.svgCross(x, y, color);
                                break;
                            case 5:
                                element = besogo.svgBlock(x, y, color);
                                break;
                        }
                    } else { // Markup is a label
                        if (!stone) { // If placing label on empty spot
                            element = makeBacker(x, y);
                            group.appendChild(element);
                        }
                        element = besogo.svgLabel(x, y, color, mark);
                    }
                    group.appendChild(element);
                    markupLayer[ fromXY(i, j) ] = element;
                } // END if (mark)
            } // END for j
        } // END for i

        // Mark last move with plus if not already marked
        if (lastMove && lastMove.x !== 0 && lastMove.y !== 0) {
            i = lastMove.x;
            j = lastMove.y;
            if (!markupLayer[ fromXY(i, j) ]) { // Last move not marked
                color = checkVariants(variants, current, i, j) ? besogo.PURP : besogo.BLUE;
                element = besogo.svgPlus(svgPos(i), svgPos(j), color);
                group.appendChild(element);
                markupLayer[ fromXY(i, j) ] = element;
            }
        }

        // Mark variants that have not already been marked above
        markRemainingVariants(variants, current, group);

        svg.replaceChild(group, markupGroup); // Replace the markup group
        markupGroup = group;
    } // END function redrawMarkup

    function makeBacker(x, y) { // Makes a label markup backer at (x, y)
        return besogo.svgEl("rect", {
            x: x - CELL_SIZE/2,
            y: y - CELL_SIZE/2,
            height: CELL_SIZE,
            width: CELL_SIZE,
            opacity: 0.85,
            stroke: "none",
            'class': 'besogo-svg-board besogo-svg-backer'
        });
    }

    // Checks if (x, y) is in variants
    function checkVariants(variants, current, x, y) {
        var i, move;
        for (i = 0; i < variants.length; i++) {
            if (variants[i] !== current) { // Skip current (within siblings)
                move = variants[i].move;
                if (move && move.x === x && move.y === y) {
                    return true;
                }
            }
        }
        return false;
    }

    // Marks variants that have not already been marked
    function markRemainingVariants(variants, current, group) {
        var element,
            move, // Variant move
            label, // Variant label
            stone, // Stone state
            i, x, y; // Scratch iteration variables

        for (i = 0; i < variants.length; i++) {
            if (variants[i] !== current) { // Skip current (within siblings)
                move = variants[i].move;
                // Check if move, not a pass, and no mark yet
                if (move && move.x !== 0 && !markupLayer[ fromXY(move.x, move.y) ]) {
                    stone = current.getStone(move.x, move.y);
                    x = svgPos(move.x); // Get SVG positions
                    y = svgPos(move.y);
                    if (!stone) { // If placing label on empty spot
                        element = makeBacker(x, y);
                        group.appendChild(element);
                    }
                    // Label variants with letters A-Z cyclically
                    label = String.fromCharCode('A'.charCodeAt(0) + (i % 26));
                    element = besogo.svgLabel(x, y, besogo.LRED, label);
                    group.appendChild(element);
                    markupLayer[ fromXY(move.x, move.y) ] = element;
                }
            }
        }
    } // END function markRemainingVariants

    // Redraws the hover layer
    function redrawHover(current) {
        if (TOUCH_FLAG) {
            return; // Do nothing for touch interfaces
        }

        var element, i, j, x, y, // Scratch iteration variables
            group = besogo.svgEl("g"), // Group holding hover layer elements
            tool = editor.getTool(),
            children,
            stone, // Scratch stone state {0, -1, 1} or move
            color; // Scratch color string

        hoverLayer = []; // Clear the references to the old layer
        group.setAttribute('opacity', '0.35');

        if (tool === 'navOnly') { // Render navOnly hover by iterating over children
            children = current.children;
            for (i = 0; i < children.length; i++) {
                stone = children[i].move;
                if (stone && stone.x !== 0) { // Child node is move and not a pass
                    x = svgPos(stone.x);
                    y = svgPos(stone.y);
                    element = besogo.svgStone(x, y, stone.color);
                    element.setAttribute('visibility', 'hidden');
                    group.appendChild(element);
                    hoverLayer[ fromXY(stone.x, stone.y) ] = element;
                }
            }
        } else { // Render hover for other tools by iterating over grid
            for (i = 1; i <= sizeX; i++) {
                for (j = 1; j <= sizeY; j++) {
                    element = null;
                    x = svgPos(i);
                    y = svgPos(j);
                    stone = current.getStone(i, j);
                    color = (stone === -1) ? "white" : "black"; // White on black
                    switch(tool) {
                        case 'auto':
                            element = besogo.svgStone(x, y, current.nextMove());
                            break;
                        case 'playB':
                            element = besogo.svgStone(x, y, -1);
                            break;
                        case 'playW':
                            element = besogo.svgStone(x, y, 1);
                            break;
                        case 'addB':
                            if (stone === -1) {
                                element = besogo.svgCross(x, y, besogo.RED);
                            } else {
                                element = besogo.svgEl('g');
                                element.appendChild(besogo.svgStone(x, y, -1));
                                element.appendChild(besogo.svgPlus(x, y, besogo.RED));
                            }
                            break;
                        case 'addW':
                            if (stone === 1) {
                                element = besogo.svgCross(x, y, besogo.RED);
                            } else {
                                element = besogo.svgEl('g');
                                element.appendChild(besogo.svgStone(x, y, 1));
                                element.appendChild(besogo.svgPlus(x, y, besogo.RED));
                            }
                            break;
                        case 'addE':
                            if (stone) {
                                element = besogo.svgCross(x, y, besogo.RED);
                            }
                            break;
                        case 'clrMark':
                            break; // Nothing
                        case 'circle':
                            element = besogo.svgCircle(x, y, color);
                            break;
                        case 'square':
                            element = besogo.svgSquare(x, y, color);
                            break;
                        case 'triangle':
                            element = besogo.svgTriangle(x, y, color);
                            break;
                        case 'cross':
                            element = besogo.svgCross(x, y, color);
                            break;
                        case 'block':
                            element = besogo.svgBlock(x, y, color);
                            break;
                        case 'label':
                            element = besogo.svgLabel(x, y, color, editor.getLabel());
                            break;
                    } // END switch (tool)
                    if (element) {
                        element.setAttribute('visibility', 'hidden');
                        group.appendChild(element);
                        hoverLayer[ fromXY(i, j) ] = element;
                    }
                } // END for j
            } // END for i
        } // END else

        svg.replaceChild(group, hoverGroup); // Replace the hover layer group
        hoverGroup = group;
    } // END function redrawHover

    function svgPos(x) {  // Converts (x, y) coordinates to SVG position
        return BOARD_MARGIN + CELL_SIZE/2 + (x-1) * CELL_SIZE;
    }

    function fromXY(x, y) { // Converts (x, y) coordinates to linear index
        return (x - 1)*sizeY + (y - 1);
    }
};


export default besogo;

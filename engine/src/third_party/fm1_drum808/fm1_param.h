/* Stand-in for FM1 Open's parameter descriptor, written for this project.
 * A drum control: integer values from 0 to max, and option names if it is a switch. */
#pragma once
#include <stdint.h>
typedef struct {
    const char *name;
    uint8_t max;
    uint8_t def;
    const char *const *names;
} fm1_param_t;
